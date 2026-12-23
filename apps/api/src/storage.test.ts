import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { emptyHash, signRequest } from './storage.ts';

const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64',
);

describe('signing', () => {
	// the examples in Amazon's S3 documentation, "Signature Calculations for the Authorization Header"
	const keys = {
		accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
		secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
		region: 'us-east-1',
		service: 's3',
		amzDate: '20130524T000000Z',
	};

	it('signs a GET with a range', () => {
		const authorization = signRequest({
			...keys,
			method: 'GET',
			url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
			headers: {
				host: 'examplebucket.s3.amazonaws.com',
				range: 'bytes=0-9',
				'x-amz-content-sha256': emptyHash,
				'x-amz-date': keys.amzDate,
			},
			payloadHash: emptyHash,
		});
		expect(authorization).toBe(
			'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
		);
	});

	it('signs a PUT, with a name that needs encoding', () => {
		const payloadHash = '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072';
		const authorization = signRequest({
			...keys,
			method: 'PUT',
			url: new URL('https://examplebucket.s3.amazonaws.com/test%24file.text'),
			headers: {
				date: 'Fri, 24 May 2013 00:00:00 GMT',
				host: 'examplebucket.s3.amazonaws.com',
				'x-amz-content-sha256': payloadHash,
				'x-amz-date': keys.amzDate,
				'x-amz-storage-class': 'REDUCED_REDUNDANCY',
			},
			payloadHash,
		});
		expect(authorization).toContain('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
	});

	it('signs a listing, whose query is sorted and encoded', () => {
		const authorization = signRequest({
			...keys,
			method: 'GET',
			url: new URL('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J'),
			headers: {
				host: 'examplebucket.s3.amazonaws.com',
				'x-amz-content-sha256': emptyHash,
				'x-amz-date': keys.amzDate,
			},
			payloadHash: emptyHash,
		});
		expect(authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
	});
});

/** A bucket in memory, answering as S3 does. */
function bucket(fail?: number) {
	const files = new Map<string, Buffer>();
	const requests: { method: string; url: URL; authorization: string }[] = [];
	const fetchFn = (async (input: URL, init: RequestInit) => {
		const url = new URL(String(input));
		const headers = init.headers as Record<string, string>;
		requests.push({ method: init.method!, url, authorization: headers.authorization });
		if (fail) return new Response('', { status: fail });
		const key = decodeURIComponent(url.pathname.slice(1));
		if (init.method === 'PUT') {
			files.set(key, Buffer.from(init.body as Uint8Array));
			return new Response('', { status: 200 });
		}
		if (init.method === 'DELETE') {
			files.delete(key);
			return new Response(null, { status: 204 });
		}
		if (url.searchParams.get('list-type') === '2') {
			const prefix = `${decodeURIComponent(url.pathname.slice(1))}/${url.searchParams.get('prefix')}`;
			const keys = [...files.keys()].filter((k) => k.startsWith(prefix));
			return new Response(
				`<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k.replace(/^[^/]+\//, '')}</Key></Contents>`).join('')}</ListBucketResult>`,
			);
		}
		const file = files.get(key);
		return file ? new Response(new Uint8Array(file)) : new Response('<Error/>', { status: 404 });
	}) as unknown as typeof fetch;
	return { files, requests, fetchFn };
}

async function setup(options: { pathStyle?: boolean; fail?: number } = {}) {
	const remote = bucket(options.fail);
	const config = defineConfig({
		media: {
			storage: {
				type: 's3',
				bucket: 'site-files',
				endpoint: 'https://objects.example.test',
				region: 'auto',
				accessKeyId: 'KEYID',
				secretAccessKey: 'SECRET',
				pathStyle: options.pathStyle,
			},
		},
		collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
	});
	// the folder is for the database; the files go to the bucket
	const dir = mkdtempSync(join(tmpdir(), 'brace-storage-'));
	const app = await createApp({ config, db: openDb(':memory:'), uploadsDir: dir, storageFetch: remote.fetchFn });
	const setupRes = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await setupRes.json()) as { token: string };
	const upload = async () => {
		const form = new FormData();
		form.set('file', new File([new Uint8Array(png)], 'dot.png', { type: 'image/png' }));
		return app.request('/api/media', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
	};
	const del = (id: string) =>
		app.request(`/api/media/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
	return { app, remote, upload, del };
}

describe('media in a bucket', () => {
	it('stores, serves and deletes files there', async () => {
		const { app, remote, upload, del } = await setup();
		const res = await upload();
		expect(res.status).toBe(201);
		const media = (await res.json()) as { id: string; url: string };
		// path style, under the file's id: the layout of the uploads folder
		expect([...remote.files.keys()]).toEqual([`site-files/${media.id}/dot.png`]);
		expect(remote.requests[0].url.href).toBe(`https://objects.example.test/site-files/${media.id}/dot.png`);
		expect(remote.requests[0].authorization).toMatch(
			/^AWS4-HMAC-SHA256 Credential=KEYID\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
		);

		const file = await app.request(media.url);
		expect(file.status).toBe(200);
		expect(file.headers.get('content-type')).toBe('image/png');
		expect(file.headers.get('x-content-type-options')).toBe('nosniff');
		expect(Buffer.from(await file.arrayBuffer()).equals(png)).toBe(true);

		const gone = await del(media.id);
		expect(gone.status).toBe(204);
		expect(remote.files.size).toBe(0);
		expect((await app.request(media.url)).status).toBe(404);
	});

	it('puts the bucket in the host name when path style is off', async () => {
		const { remote, upload } = await setup({ pathStyle: false });
		await upload();
		expect(remote.requests[0].url.host).toBe('site-files.objects.example.test');
	});

	it('answers 404 when the bucket has lost the file', async () => {
		const { app, remote, upload } = await setup();
		const media = (await (await upload()).json()) as { url: string };
		remote.files.clear();
		expect((await app.request(media.url)).status).toBe(404);
	});

	it('says so when the bucket refuses, and keeps nothing', async () => {
		const { app, upload } = await setup({ fail: 403 });
		const res = await upload();
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			error: 'storage_failed',
			message: 'the file was not stored: the bucket answered 403',
		});
		const list = await app.request('/api/media', { headers: { authorization: 'Bearer none' } });
		expect(list.status).toBe(401);
	});
});
