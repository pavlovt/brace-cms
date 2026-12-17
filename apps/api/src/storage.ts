// Where uploaded files are kept: a folder next to the database, or an S3-compatible bucket.
import { createHash, createHmac } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { MediaStorage } from '@brace-cms/schema';

/** Files by key, `<id>/<filename>`: the same names on disk and in a bucket. */
export type Storage = {
	put(key: string, bytes: Buffer, type: string): Promise<void>;
	/** The file's bytes, or null when there is no such file. */
	get(key: string): Promise<ReadableStream | null>;
	/** Removes every file whose key starts with the prefix. */
	remove(prefix: string): Promise<void>;
	/** True when files are somewhere else than this machine's disk. */
	remote: boolean;
};

export function diskStorage(dir: string): Storage {
	return {
		remote: false,
		async put(key, bytes) {
			if (!dir) throw new Error('there is no uploads folder: this database has no file');
			const file = join(dir, key);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, bytes);
		},
		async get(key) {
			const file = join(dir, key);
			return existsSync(file) ? (Readable.toWeb(createReadStream(file)) as ReadableStream) : null;
		},
		async remove(prefix) {
			rmSync(join(dir, prefix), { recursive: true, force: true });
		},
	};
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();

/** Percent-encoding as AWS wants it: everything but letters, digits and `-._~`. */
const encode = (text: string) =>
	encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export const emptyHash = sha256('');

/**
 * The `Authorization` header of AWS Signature Version 4. `headers` are the ones to sign, with
 * lower-case names and `host` among them; `payloadHash` is the SHA-256 of the body.
 */
export function signRequest(input: {
	method: string;
	url: URL;
	headers: Record<string, string>;
	payloadHash: string;
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	service: string;
	/** `20130524T000000Z` */
	amzDate: string;
}) {
	const { method, url, headers, payloadHash, accessKeyId, secretAccessKey, region, service, amzDate } = input;
	const names = Object.keys(headers).sort();
	const query = [...url.searchParams.entries()]
		.map(([k, v]) => [encode(k), encode(v)])
		.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
		.map(([k, v]) => `${k}=${v}`)
		.join('&');
	const canonical = [
		method,
		url.pathname,
		query,
		// one line each, then a blank line
		`${names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, ' ')}`).join('\n')}\n`,
		names.join(';'),
		payloadHash,
	].join('\n');
	const day = amzDate.slice(0, 8);
	const scope = `${day}/${region}/${service}/aws4_request`;
	const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
	const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
	const signature = createHmac('sha256', key).update(toSign).digest('hex');
	return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

const unxml = (text: string) =>
	text.replace(
		/&(lt|gt|quot|apos|amp);/g,
		(_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]!,
	);

export class StorageFailed extends Error {}

export function s3Storage(config: MediaStorage, fetchFn: typeof fetch = fetch): Storage {
	const { bucket, accessKeyId, secretAccessKey, pathStyle = true } = config;
	const region = config.region ?? 'us-east-1';
	const endpoint = new URL(config.endpoint ?? `https://s3.${region}.amazonaws.com`);

	/** One signed request; the path is the key, or empty for the bucket itself. */
	const call = async (
		method: string,
		key: string,
		{ query = {}, body, type }: { query?: Record<string, string>; body?: Buffer; type?: string } = {},
	) => {
		const url = new URL(endpoint);
		if (pathStyle)
			url.pathname = `${endpoint.pathname.replace(/\/$/, '')}/${encode(bucket)}${key ? `/${key.split('/').map(encode).join('/')}` : ''}`;
		else {
			url.hostname = `${bucket}.${endpoint.hostname}`;
			url.pathname = `${endpoint.pathname.replace(/\/$/, '')}/${key.split('/').map(encode).join('/')}`;
		}
		for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
		const payloadHash = body ? sha256(body) : emptyHash;
		const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
		const signed = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
		const authorization = signRequest({
			method,
			url,
			headers: signed,
			payloadHash,
			accessKeyId,
			secretAccessKey,
			region,
			service: 's3',
			amzDate,
		});
		let res: Response;
		try {
			res = await fetchFn(url, {
				method,
				headers: {
					'x-amz-content-sha256': payloadHash,
					'x-amz-date': amzDate,
					authorization,
					...(type ? { 'content-type': type } : {}),
				},
				body: body ? new Uint8Array(body) : undefined,
				signal: AbortSignal.timeout(60_000),
			});
		} catch (e) {
			throw new StorageFailed(`the bucket could not be reached: ${(e as Error).message}`);
		}
		return res;
	};
	const refused = (res: Response, what: string) => new StorageFailed(`${what}: the bucket answered ${res.status}`);

	return {
		remote: true,
		async put(key, bytes, type) {
			const res = await call('PUT', key, { body: bytes, type });
			if (!res.ok) throw refused(res, 'the file was not stored');
		},
		async get(key) {
			const res = await call('GET', key);
			if (res.status === 404) return null;
			if (!res.ok) throw refused(res, 'the file was not read');
			return res.body;
		},
		async remove(prefix) {
			let token: string | undefined;
			do {
				const res = await call('GET', '', {
					query: { 'list-type': '2', prefix: `${prefix}/`, ...(token ? { 'continuation-token': token } : {}) },
				});
				if (!res.ok) throw refused(res, 'the files were not listed');
				const xml = await res.text();
				for (const [, key] of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
					const gone = await call('DELETE', unxml(key));
					if (!gone.ok && gone.status !== 404) throw refused(gone, 'a file was not removed');
				}
				token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
					? unxml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '')
					: undefined;
			} while (token);
		},
	};
}

export const createStorage = (
	config: MediaStorage | undefined,
	dir: string | undefined,
	fetchFn?: typeof fetch,
): Storage => (config ? s3Storage(config, fetchFn) : diskStorage(dir ?? ''));
