import dns from 'node:dns';
import http, { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createEmbeds } from './embeds.ts';
import { isPrivateAddress, safeFetch } from './safe-fetch.ts';
import { importWordpress } from './wordpress.ts';

// the smallest PNG header that says its size
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000003', 'hex');

/** A server on 127.0.0.1 that counts the calls it gets. Nothing in this file reaches the internet. */
const local = async (answer: (req: http.IncomingMessage, res: http.ServerResponse) => void = () => {}) => {
	const calls: { path: string; headers: IncomingHttpHeaders }[] = [];
	const made = createServer((req, res) => {
		calls.push({ path: `${req.method} ${req.url}`, headers: req.headers });
		answer(req, res);
		if (!res.writableEnded && req.url !== '/slow') res.end(req.url?.endsWith('.png') ? png : 'ok');
	});
	await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve));
	return {
		server: made,
		calls,
		port: (made.address() as AddressInfo).port,
		url: `http://127.0.0.1:${(made.address() as AddressInfo).port}`,
	};
};
const servers: Server[] = [];
let server: Awaited<ReturnType<typeof local>>;
let base: string;
let calls: { path: string; headers: IncomingHttpHeaders }[];
/** What the server was asked for. */
const hits = () => calls.map((c) => c.path);
beforeEach(async () => {
	server = await local((req, res) => {
		if (req.url === '/big') {
			res.write('x'.repeat(600));
			res.end('x'.repeat(600));
		} else if (req.url === '/loop') res.writeHead(302, { location: '/loop' }).end();
	});
	servers.push(server.server);
	base = server.url;
	calls = server.calls;
});
afterEach(async () => {
	vi.restoreAllMocks();
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise((resolve) => s.close(resolve));
	}
});

/** Makes `dns.lookup` answer with these addresses, one list per call, the last one again after that. */
const resolveTo = (...answers: string[][]) => {
	let call = 0;
	return vi.spyOn(dns, 'lookup').mockImplementation(((
		_host: string,
		_options: unknown,
		callback: (e: null, a: dns.LookupAddress[]) => void,
	) => {
		const list = answers[Math.min(call++, answers.length - 1)];
		process.nextTick(() =>
			callback(
				null,
				list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
			),
		);
	}) as unknown as typeof dns.lookup);
};

describe('isPrivateAddress', () => {
	it('refuses loopback, private, link-local, CGNAT, metadata, multicast and reserved addresses', () => {
		const refused = [
			'0.0.0.0',
			'0.1.2.3',
			'10.0.0.1',
			'10.255.255.255',
			'100.64.0.1',
			'100.100.100.200',
			'100.127.255.255',
			'127.0.0.1',
			'127.255.255.254',
			'169.254.0.1',
			'169.254.169.254',
			'172.16.0.1',
			'172.31.255.255',
			'192.0.0.192',
			'192.0.2.1',
			'192.88.99.1',
			'192.168.1.1',
			'198.18.0.1',
			'198.51.100.1',
			'203.0.113.1',
			'224.0.0.1',
			'239.255.255.250',
			'240.0.0.1',
			'255.255.255.255',
			'::',
			'::1',
			'::7f00:1',
			'fe80::1',
			'fe80::1%eth0',
			'febf::1',
			'fc00::1',
			'fd00:ec2::254',
			'ff02::1',
			'2001::1',
			'2001:db8::1',
			'100::1',
			// IPv4 inside IPv6: mapped, NAT64 and 6to4
			'::ffff:127.0.0.1',
			'::ffff:7f00:1',
			'0:0:0:0:0:ffff:a9fe:a9fe',
			'::ffff:10.0.0.1',
			'64:ff9b::a00:1',
			'64:ff9b::127.0.0.1',
			'2002:7f00:1::1',
			'2002:a9fe:a9fe::',
			// not an address at all
			'',
			'localhost',
			'127.0.0.1.nip.io',
		];
		expect(refused.filter((ip) => !isPrivateAddress(ip))).toEqual([]);
	});

	it('lets public addresses through', () => {
		const allowed = [
			'8.8.8.8',
			'1.1.1.1',
			'93.184.215.14',
			'100.63.255.255',
			'100.128.0.1',
			'172.15.255.255',
			'172.32.0.1',
			'192.169.0.1',
			'11.0.0.1',
			'2606:4700:4700::1111',
			'2a00:1450:4001:80b::200e',
			'::ffff:8.8.8.8',
			'64:ff9b::808:808',
			'2002:808:808::1',
		];
		expect(allowed.filter((ip) => isPrivateAddress(ip))).toEqual([]);
	});
});

describe('safeFetch', () => {
	it('refuses a loopback address in any spelling, and calls it only with allowPrivate', async () => {
		const { port } = server;
		const spellings = [
			'127.0.0.1',
			'2130706433',
			'0x7f000001',
			'0x7f.1',
			'017700000001',
			'0177.0.0.1',
			'127.1',
			'0',
			'[::1]',
			'[::ffff:127.0.0.1]',
			'[::ffff:7f00:1]',
		];
		for (const host of spellings) {
			await expect(safeFetch(`http://${host}:${port}/`), host).rejects.toThrow(/is a private address/);
		}
		await expect(safeFetch(`http://localhost:${port}/`)).rejects.toThrow(/^localhost resolves to a private address$/);
		expect(hits()).toEqual([]);

		const res = await safeFetch(`${base}/`, { allowPrivate: true });
		expect([res.status, await res.text()]).toEqual([200, 'ok']);
		expect(hits()).toEqual(['GET /']);
	});

	it('refuses a name that resolves to a private address, or to any private one among others', async () => {
		resolveTo(['169.254.169.254']);
		await expect(safeFetch('http://metadata.example/latest')).rejects.toThrow(
			/^metadata\.example resolves to a private address$/,
		);
		vi.restoreAllMocks();
		resolveTo(['93.184.215.14', '127.0.0.1']);
		await expect(safeFetch(`http://mixed.example:${server.port}/`)).rejects.toThrow(
			/^mixed\.example resolves to a private address$/,
		);
		expect(hits()).toEqual([]);
	});

	it('connects to the address it resolved and checked, and keeps the name in Host', async () => {
		// a second lookup would answer 127.0.0.2, where nothing listens: the call is made to the first answer
		const lookup = resolveTo(['127.0.0.1'], ['127.0.0.2']);
		const res = await safeFetch(`http://rebind.example:${server.port}/`, { allowPrivate: true });
		expect(await res.text()).toBe('ok');
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(calls[0].headers.host).toBe(`rebind.example:${server.port}`);
	});

	it('checks every redirect by the same rules', async () => {
		// the first answer comes from a public server, faked so that nothing leaves this machine
		const redirectFrom = (location: string) =>
			vi.spyOn(http, 'request').mockImplementationOnce(((
				_url: URL,
				_options: unknown,
				callback: (res: http.IncomingMessage) => void,
			) => {
				process.nextTick(() =>
					callback(
						Object.assign(Readable.from([]), {
							statusCode: 302,
							statusMessage: 'Found',
							headers: { location },
						}) as unknown as http.IncomingMessage,
					),
				);
				return new PassThrough() as unknown as http.ClientRequest;
			}) as unknown as typeof http.request);

		redirectFrom(`${base}/inside`);
		await expect(safeFetch('http://public.example/')).rejects.toThrow('127.0.0.1 is a private address');
		redirectFrom(`http://inside.example:${server.port}/`);
		resolveTo(['10.0.0.1']);
		await expect(safeFetch('http://public.example/')).rejects.toThrow(
			/^inside\.example resolves to a private address$/,
		);
		redirectFrom('file:///etc/passwd');
		await expect(safeFetch('http://public.example/')).rejects.toThrow('file: addresses are not called');
		expect(hits()).toEqual([]);
	});

	it('follows at most 5 redirects, returns one with manual and fails with error', async () => {
		await expect(safeFetch(`${base}/loop`, { allowPrivate: true })).rejects.toThrow('more than 5 redirects');
		expect(hits()).toHaveLength(6);
		expect((await safeFetch(`${base}/loop`, { allowPrivate: true, redirect: 'manual' })).status).toBe(302);
		await expect(safeFetch(`${base}/loop`, { allowPrivate: true, redirect: 'error' })).rejects.toThrow(
			'answered with a redirect',
		);
	});

	it('drops credentials on a redirect to another origin, and a POST body on a 302', async () => {
		const other = await local();
		servers.push(other.server);
		const from = await local((_, res) => void res.writeHead(302, { location: `${other.url}/to` }).end());
		servers.push(from.server);
		const res = await safeFetch(`${from.url}/from`, {
			method: 'POST',
			body: '{}',
			headers: { authorization: 'Bearer secret', cookie: 'a=b', 'content-type': 'application/json', 'x-kept': '1' },
			allowPrivate: true,
		});
		expect(res.status).toBe(200);
		expect(from.calls[0].headers).toMatchObject({ authorization: 'Bearer secret', cookie: 'a=b' });
		expect(other.calls[0].path).toBe('GET /to');
		expect(other.calls[0].headers).not.toHaveProperty('authorization');
		expect(other.calls[0].headers).not.toHaveProperty('cookie');
		expect(other.calls[0].headers).not.toHaveProperty('content-type');
		expect(other.calls[0].headers['x-kept']).toBe('1');
	});

	it('stops a long answer and a slow server', async () => {
		const big = await safeFetch(`${base}/big`, { allowPrivate: true, maxBytes: 1000 });
		await expect(big.text()).rejects.toThrow();
		await expect(safeFetch(`${base}/x.png`, { allowPrivate: true, maxBytes: 10 })).rejects.toThrow(
			'the answer is larger than 10 bytes',
		);
		expect(
			Buffer.from(await (await safeFetch(`${base}/x.png`, { allowPrivate: true, maxBytes: 100 })).arrayBuffer()),
		).toEqual(png);
		const slow = safeFetch(`${base}/slow`, { allowPrivate: true, signal: AbortSignal.timeout(50) });
		await expect(slow).rejects.toMatchObject({ name: 'TimeoutError' });
	});

	it('fails on a 101 Switching Protocols answer instead of waiting for ever', async () => {
		const upgrading = createNetServer((socket) =>
			socket.once('data', () =>
				socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'),
			),
		);
		await new Promise<void>((resolve) => upgrading.listen(0, '127.0.0.1', resolve));
		try {
			const started = Date.now();
			const call = safeFetch(`http://127.0.0.1:${(upgrading.address() as AddressInfo).port}/`, {
				allowPrivate: true,
				signal: AbortSignal.timeout(1000),
			});
			const settled = await Promise.race([
				call.then(
					() => 'answered',
					() => 'failed',
				),
				new Promise((resolve) => setTimeout(resolve, 2000, 'pending')),
			]);
			expect(settled).toBe('failed');
			expect(Date.now() - started).toBeLessThan(1500);
		} finally {
			await new Promise((resolve) => upgrading.close(resolve));
		}
	});
});

describe('callers of safeFetch', () => {
	const collections: Config['collections'] = [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }];

	const adminOf = async (config: Config) => {
		const app = await createApp({ config: defineConfig(config), db: openDb(':memory:') });
		const { token } = (await (
			await app.request('/api/auth/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
			})
		).json()) as { token: string };
		const send = async (method: string, path: string, body?: unknown) =>
			(await app.request(path, {
				method,
				headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
				body: body === undefined ? undefined : JSON.stringify(body),
			})) as Response;
		return send;
	};

	const ping = async (config: Config) => {
		const send = await adminOf(config);
		const { id } = (await (
			await send('POST', '/api/webhooks', { name: 'Local', url: `${base}/hook`, events: ['entry.publish'] })
		).json()) as {
			id: string;
		};
		expect((await send('POST', `/api/webhooks/${id}/test`)).status).toBe(202);
		return vi.waitFor(async () => {
			const [delivery] = (await (await send('GET', `/api/webhooks/${id}/deliveries`)).json()) as {
				status: string;
				attempts: { error: string | null }[];
			}[];
			expect(delivery.attempts).toHaveLength(1);
			return delivery;
		});
	};

	it('a webhook to a private address is refused and logged as a failed try', async () => {
		const delivery = await ping({ collections });
		expect(delivery.attempts[0].error).toMatch(/private address/);
		expect(hits()).toEqual([]);
	});

	it('a webhook to a private address is sent with webhooks.allowPrivate', async () => {
		const delivery = await ping({ collections, webhooks: { allowPrivate: true } });
		expect(delivery).toMatchObject({ status: 'success', attempts: [{ error: null }] });
		expect(hits()).toEqual(['POST /hook']);
	});

	it('an oEmbed lookup at a private address is refused', async () => {
		const send = await adminOf({
			collections: [{ slug: 'pages', fields: [{ name: 'video', type: 'embed' }] }],
			embeds: { mastodon: ['127.0.0.1'] },
		});
		const res = await send('POST', '/api/pages', { video: 'https://127.0.0.1/@ana/1' });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { issues: Record<string, string[]> }).issues.video[0]).toMatch(/private address/);
	});

	describe('the WordPress import', () => {
		let dir: string;
		beforeEach(() => {
			dir = mkdtempSync(join(tmpdir(), 'brace-safe-'));
		});
		afterEach(() => rmSync(dir, { recursive: true, force: true }));

		const config = (more: Partial<Config> = {}) =>
			defineConfig({
				collections: [
					{
						slug: 'posts',
						fields: [
							{ name: 'title', type: 'text' },
							{ name: 'cover', type: 'upload' },
						],
					},
				],
				...more,
			});
		const xml = () => `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>
<item><title>Hi</title><wp:post_id>1</wp:post_id><wp:post_type>post</wp:post_type><wp:status>publish</wp:status>
<wp:postmeta><wp:meta_key>_thumbnail_id</wp:meta_key><wp:meta_value>2</wp:meta_value></wp:postmeta></item>
<item><title>Photo</title><wp:post_id>2</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>${base}/photo.png</wp:attachment_url></item>
</channel></rss>`;
		const mapping = { posts: { collection: 'posts', fields: { title: 'title', image: 'cover' } } };

		it('does not download an image from a private address', async () => {
			const result = await importWordpress(openDb(':memory:'), config(), xml(), mapping, { uploadsDir: dir });
			expect(result.notes.join('\n')).toMatch(/was not downloaded \(.*private address/);
			expect(hits()).toEqual([]);
		});

		it('downloads it with webhooks.allowPrivate', async () => {
			const result = await importWordpress(
				openDb(':memory:'),
				config({ webhooks: { allowPrivate: true } }),
				xml(),
				mapping,
				{ uploadsDir: dir },
			);
			expect(result).toMatchObject({ problems: [], images: 1 });
			expect(hits()).toEqual(['GET /photo.png']);
		});

		it('lets go of a failed answer without reading it', async () => {
			const cancel = vi.fn();
			const gone = (async () => new Response(new ReadableStream({ cancel }), { status: 404 })) as typeof fetch;
			const result = await importWordpress(openDb(':memory:'), config(), xml(), mapping, {
				uploadsDir: dir,
				fetchFn: gone,
			});
			expect(result.notes.join('\n')).toContain('the server answered 404');
			expect(cancel).toHaveBeenCalled();
		});
	});

	it('an oEmbed lookup lets go of a failed answer without reading it', async () => {
		const cancel = vi.fn();
		const resolve = createEmbeds({
			mastodon: [],
			fetchFn: (async () => new Response(new ReadableStream({ cancel }), { status: 404 })) as typeof fetch,
		});
		const issues = await resolve(
			{ slug: 'pages', fields: [{ name: 'video', type: 'embed' }] },
			{ video: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
			null,
		);
		expect(issues.video[0]).toMatch(/404/);
		expect(cancel).toHaveBeenCalled();
	});
});
