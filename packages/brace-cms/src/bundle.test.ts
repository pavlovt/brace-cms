import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetsHandler, typeOf } from './bundle.ts';

const b64 = (text: string) => Buffer.from(text).toString('base64');

describe('the embedded admin files', () => {
	const handler = assetsHandler([
		{ path: '/_app/immutable/app.js', type: 'text/javascript', data: b64('console.log(1)') },
		{ path: '/_app/immutable/app.js.br', type: 'text/javascript', data: b64('brotli bytes') },
		{ path: '/_app/version.json', type: 'application/json', data: b64('{"version":"1"}') },
	]);
	const server = createServer((req, res) => {
		if (!handler(req, res)) res.writeHead(404).end('elsewhere');
	});
	let url = '';
	beforeAll(async () => {
		await new Promise<void>((done) => server.listen(0, done));
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(() => void server.close());

	it('serves a file with its type, and keeps what is under immutable for a year', async () => {
		const res = await fetch(`${url}/_app/immutable/app.js`, { headers: { 'accept-encoding': 'identity' } });
		expect(res.status).toBe(200);
		expect(await res.text()).toBe('console.log(1)');
		expect(res.headers.get('content-type')).toBe('text/javascript');
		expect(res.headers.get('cache-control')).toBe('public,max-age=31536000,immutable');
		const other = await fetch(`${url}/_app/version.json`);
		expect(other.headers.get('cache-control')).toBeNull();
	});

	it('answers 304 to a matching ETag', async () => {
		const first = await fetch(`${url}/_app/version.json`);
		const etag = first.headers.get('etag')!;
		expect(etag).toMatch(/^"[\w-]+"$/);
		const again = await fetch(`${url}/_app/version.json`, { headers: { 'if-none-match': etag } });
		expect(again.status).toBe(304);
		expect((await fetch(`${url}/_app/version.json`, { headers: { 'if-none-match': '"other"' } })).status).toBe(200);
	});

	it('sends the compressed copy to a browser that takes it, under its own ETag', async () => {
		const plain = await fetch(`${url}/_app/immutable/app.js`, { headers: { 'accept-encoding': 'identity' } });
		const res = await fetch(`${url}/_app/immutable/app.js`, { headers: { 'accept-encoding': 'br' } });
		expect(res.headers.get('content-encoding')).toBe('br');
		expect(res.headers.get('vary')).toBe('Accept-Encoding');
		expect(res.headers.get('etag')).not.toBe(plain.headers.get('etag'));
	});

	it('leaves other paths and methods to the rest of the server', async () => {
		expect(await (await fetch(`${url}/posts`)).text()).toBe('elsewhere');
		expect(await (await fetch(`${url}/_app/version.json`, { method: 'POST' })).text()).toBe('elsewhere');
	});

	it('names the type of a compressed copy after the file it came from', () => {
		expect(typeOf('/a/b.css.br')).toBe('text/css');
		expect(typeOf('/a/b.woff2')).toBe('font/woff2');
		expect(typeOf('/a/b.unknown')).toBe('application/octet-stream');
	});
});
