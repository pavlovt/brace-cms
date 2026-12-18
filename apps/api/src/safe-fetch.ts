// Calls to addresses that come from stored data or from people: webhooks, automations, oEmbed lookups and
// the WordPress image download. Only http and https, only public addresses unless `allowPrivate`, and the
// socket connects to the very address that was checked: the check runs in the connection's own `lookup`, so
// a name can't answer with a public address for the check and a private one for the call (DNS rebinding).
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

const maxRedirects = 5;
const defaultTimeoutMs = 30_000;

const private4 = new BlockList();
for (const [net, bits] of [
	['0.0.0.0', 8], // "this network"
	['10.0.0.0', 8],
	['100.64.0.0', 10], // carrier-grade NAT, and some clouds' metadata (100.100.100.200)
	['127.0.0.0', 8],
	['169.254.0.0', 16], // link-local, and the cloud metadata address 169.254.169.254
	['172.16.0.0', 12],
	['192.0.0.0', 24], // IETF protocol assignments, and Oracle's metadata (192.0.0.192)
	['192.0.2.0', 24], // documentation
	['192.88.99.0', 24], // 6to4 relays
	['192.168.0.0', 16],
	['198.18.0.0', 15], // benchmarking
	['198.51.100.0', 24], // documentation
	['203.0.113.0', 24], // documentation
	['224.0.0.0', 4], // multicast
	['240.0.0.0', 4], // reserved, and broadcast
] as const) {
	private4.addSubnet(net, bits, 'ipv4');
}

/** IPv6 is public only in global unicast (2000::/3), and not even all of that. */
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const private6 = new BlockList();
for (const [net, bits] of [
	['2001::', 23], // IETF protocol assignments, Teredo among them
	['2001:db8::', 32], // documentation
	['3fff::', 20], // documentation
] as const) {
	private6.addSubnet(net, bits, 'ipv6');
}

/** The eight 16-bit groups of an IPv6 address that `isIP` accepted. */
export function groups(ip: string): number[] {
	let text = ip;
	const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (dotted) {
		const [a, b, c, d] = dotted.slice(1).map(Number);
		text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head, tail] = text.split('::');
	const start = head ? head.split(':') : [];
	const end = tail ? tail.split(':') : [];
	const fill = tail === undefined ? [] : Array<string>(8 - start.length - end.length).fill('0');
	return [...start, ...fill, ...end].map((group) => parseInt(group, 16));
}

const ipv4Of = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

/**
 * Whether an address is one a call from stored data must not reach: loopback, private (RFC 1918, ULA),
 * link-local, carrier-grade NAT, cloud metadata, multicast, documentation or reserved. An IPv4 address
 * inside an IPv6 one (`::ffff:127.0.0.1`, NAT64, 6to4) counts as itself. Anything that isn't an address is.
 */
export function isPrivateAddress(ip: string): boolean {
	const family = isIP(ip);
	if (family === 4) return private4.check(ip, 'ipv4');
	if (family !== 6 || ip.includes('%')) return true; // a zone id (`fe80::1%eth0`) is link-local
	const g = groups(ip);
	const zeros = (from: number, to: number) => g.slice(from, to).every((n) => n === 0);
	if (zeros(0, 5) && g[5] === 0xffff) return private4.check(ipv4Of(g[6], g[7]), 'ipv4'); // IPv4-mapped
	if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return private4.check(ipv4Of(g[6], g[7]), 'ipv4'); // NAT64
	if (g[0] === 0x2002) return private4.check(ipv4Of(g[1], g[2]), 'ipv4'); // 6to4
	return !global6.check(ip, 'ipv6') || private6.check(ip, 'ipv6');
}

// the address a name resolves to stays out of the message, which ends up in the delivery log
const refusal = (host: string, literal: boolean) =>
	new Error(literal ? `${host} is a private address` : `${host} resolves to a private address`);

/** Resolves a name for the socket, and refuses it when any of its addresses is private. */
const lookupFor =
	(allowPrivate: boolean): LookupFunction =>
	(hostname, options, callback) => {
		dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
			if (error) return callback(error, '');
			const bad = allowPrivate ? undefined : addresses.find((a) => isPrivateAddress(a.address));
			if (bad) return callback(refusal(hostname, false), '');
			if (!addresses.length) return callback(new Error(`${hostname} has no address`), '');
			if (options.all) callback(null, addresses);
			else callback(null, addresses[0].address, addresses[0].family);
		});
	};

export type SafeInit = Omit<RequestInit, 'body'> & {
	body?: string | Uint8Array | null;
	/** Lets the call reach loopback, private and link-local addresses, for intranet setups. Default: false. */
	allowPrivate?: boolean;
	/** The most bytes of the answer's body that may be read; a longer one fails while it is read. */
	maxBytes?: number;
};

type Hop = {
	method: string;
	headers: Headers;
	body: string | Uint8Array | undefined;
	signal: AbortSignal;
	allowPrivate: boolean;
	maxBytes?: number;
};

/** One request, without following a redirect. */
function request(url: URL, { method, headers, body, signal, allowPrivate, maxBytes }: Hop): Promise<Response> {
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		return Promise.reject(new Error(`${url.protocol} addresses are not called`));
	const host = url.hostname.replace(/^\[|\]$/g, '');
	// a literal address never reaches `lookup`
	if (!allowPrivate && isIP(host) && isPrivateAddress(host)) return Promise.reject(refusal(host, true));
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		let answer: http.IncomingMessage | undefined;
		const abort = () => {
			req.destroy(signal.reason);
			answer?.destroy(signal.reason);
			reject(signal.reason); // always settle, whatever events Node does or doesn't emit
		};
		const done = () => signal.removeEventListener('abort', abort);
		const req = (url.protocol === 'https:' ? https : http).request(
			url,
			// a fresh socket each time: a pooled one could have been opened under other rules. No agent also means
			// no HTTP_PROXY: a proxy would resolve the name itself, past the check in `lookup`
			{ method, headers: Object.fromEntries(headers), agent: false, lookup: lookupFor(allowPrivate) },
			(res) => {
				answer = res;
				res.on('close', done);
				try {
					const status = res.statusCode ?? 0;
					if (maxBytes !== undefined && Number(res.headers['content-length']) > maxBytes)
						throw new Error(`the answer is larger than ${maxBytes} bytes`);
					const answerHeaders = new Headers();
					for (const [name, value] of Object.entries(res.headers))
						for (const one of [value ?? []].flat()) answerHeaders.append(name, one);
					const empty = method === 'HEAD' || status === 204 || status === 205 || status === 304;
					if (empty) res.on('error', () => {}).resume();
					else if (maxBytes !== undefined) {
						let size = 0;
						res.on('data', (chunk: Buffer) => {
							size += chunk.length;
							if (size > maxBytes) res.destroy(new Error(`the answer is larger than ${maxBytes} bytes`));
						});
					}
					const stream = empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
					resolve(new Response(stream, { status, statusText: res.statusMessage, headers: answerHeaders }));
				} catch (e) {
					res.destroy();
					reject(e);
				}
			},
		);
		signal.addEventListener('abort', abort, { once: true });
		req.on('error', (e) => {
			done();
			reject(e);
		});
		// Node destroys the socket of an upgrade no one listens for, without 'response' or 'error'
		req.on('upgrade', (_res, socket) => {
			socket.destroy();
			done();
			reject(new Error(`${url.host} switched protocols`));
		});
		req.end(body);
	});
}

/**
 * `fetch` for an address taken from stored data or from a person. It refuses private addresses unless
 * `allowPrivate`, checks every redirect by the same rules (at most 5; `redirect: 'manual'` returns it and
 * `'error'` fails), drops `Authorization` and `Cookie` on a redirect to another origin, and stops after
 * 30 s without a `signal`.
 */
export async function safeFetch(input: string | URL, init: SafeInit = {}): Promise<Response> {
	const { redirect = 'follow', allowPrivate = false, maxBytes } = init;
	const signal = init.signal ?? AbortSignal.timeout(defaultTimeoutMs);
	let url = new URL(input);
	let method = (init.method ?? 'GET').toUpperCase();
	let body = init.body ?? undefined;
	const headers = new Headers(init.headers);
	for (let hops = 0; ; hops++) {
		const res = await request(url, { method, headers, body, signal, allowPrivate, maxBytes });
		const location = res.headers.get('location');
		if (res.status < 300 || res.status > 399 || res.status === 304 || !location || redirect === 'manual') return res;
		await res.body?.cancel();
		if (redirect === 'error') throw new Error(`${url.host} answered with a redirect`);
		if (hops >= maxRedirects) throw new Error(`more than ${maxRedirects} redirects`);
		const next = new URL(location, url);
		if (next.origin !== url.origin)
			for (const name of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(name);
		if (
			(res.status === 303 && method !== 'HEAD') ||
			((res.status === 301 || res.status === 302) && method === 'POST')
		) {
			method = 'GET';
			body = undefined;
			for (const name of ['content-type', 'content-length']) headers.delete(name);
		}
		url = next;
	}
}
