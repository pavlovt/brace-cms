import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createCms } from './server.ts';

const key = Symbol.for('brace-cms.api');
const global = globalThis as Record<symbol, unknown>;
const env = { ...process.env };
const config = defineConfig({ collections: [] });
const loadAdmin = async () => ({
	handler: ((_req: unknown, res: { end: (s: string) => void }) => res.end('admin')) as never,
});

afterEach(() => {
	delete global[key];
	for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
	Object.assign(process.env, env);
});

describe('the admin and the API in one process', () => {
	it('gives the admin the API handler, and takes it away on close', async () => {
		const cms = await createCms({ config, db: ':memory:', loadAdmin });
		const call = global[key] as (req: Request) => Promise<Response>;
		expect(typeof call).toBe('function');
		const res = await call(new Request('http://127.0.0.1:4000/api/auth/status'));
		expect(res.status).toBe(200);
		cms.close();
		expect(global[key]).toBeUndefined();
	});

	it('passes its version to the environment status, and none when it has none', async () => {
		const versionOf = async (version?: string) => {
			const cms = await createCms({ config, db: ':memory:', admin: false, version });
			const setup = await cms.app.request('/api/auth/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
			});
			const { token } = (await setup.json()) as { token: string };
			const res = await cms.app.request('/api/configuration/environment', {
				headers: { authorization: `Bearer ${token}` },
			});
			cms.close();
			return ((await res.json()) as { version: string | null }).version;
		};
		expect(await versionOf('1.2.3')).toBe('1.2.3');
		expect(await versionOf()).toBeNull();
	});

	it('leaves it out when the admin is off', async () => {
		const cms = await createCms({ config, db: ':memory:', admin: false });
		expect(global[key]).toBeUndefined();
		cms.close();
	});

	it('sets ADDRESS_HEADER and trusts x-forwarded-proto only when trustProxy is on', async () => {
		let seenHeaders: Record<string, unknown> = {};
		const captureAdmin = async () => ({
			handler: ((req: IncomingMessage, res: ServerResponse) => {
				seenHeaders = { ...req.headers };
				res.end('admin');
			}) as never,
		});
		const runReq = (cms: Awaited<ReturnType<typeof createCms>>, headers: Record<string, string> = {}) =>
			new Promise<void>((resolve) => {
				const req = { url: '/login', headers: { ...headers }, socket: {} } as unknown as IncomingMessage;
				const res = { end: () => resolve(), writeHead: () => res } as unknown as ServerResponse;
				cms.handler(req, res);
			});

		// trustProxy off: no ADDRESS_HEADER, no XFF_DEPTH, PROTOCOL_HEADER is not x-forwarded-proto,
		// spoofed x-forwarded-proto is never forwarded/trusted
		const cmsOff = await createCms({ config, db: ':memory:', loadAdmin: captureAdmin });
		expect(process.env.ADDRESS_HEADER).toBeUndefined();
		expect(process.env.XFF_DEPTH).toBeUndefined();
		expect(process.env.PROTOCOL_HEADER).not.toBe('x-forwarded-proto');
		expect(process.env.HOST_HEADER).toBe('host');

		await runReq(cmsOff, {});
		expect(seenHeaders['x-forwarded-proto']).toBeUndefined();
		expect(seenHeaders[process.env.PROTOCOL_HEADER!]).toBe('http');

		await runReq(cmsOff, { 'x-forwarded-proto': 'https', [process.env.PROTOCOL_HEADER!]: 'https' });
		expect(seenHeaders[process.env.PROTOCOL_HEADER!]).toBe('http');
		cmsOff.close();

		// Reset env before trustProxy: true
		for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
		Object.assign(process.env, env);

		// trustProxy: true sets ADDRESS_HEADER, XFF_DEPTH=1, PROTOCOL_HEADER=x-forwarded-proto, HOST_HEADER=host (never the client-controllable x-forwarded-host)
		const cmsOn = await createCms({
			config: defineConfig({ collections: [], trustProxy: true }),
			db: ':memory:',
			loadAdmin: captureAdmin,
		});
		expect(process.env.ADDRESS_HEADER).toBe('x-forwarded-for');
		expect(process.env.XFF_DEPTH).toBe('1');
		expect(process.env.PROTOCOL_HEADER).toBe('x-forwarded-proto');
		expect(process.env.HOST_HEADER).toBe('host');

		await runReq(cmsOn, {});
		expect(seenHeaders['x-forwarded-proto']).toBe('http');
		await runReq(cmsOn, { 'x-forwarded-proto': 'https' });
		expect(seenHeaders['x-forwarded-proto']).toBe('https');
		cmsOn.close();

		// Reset env before trustProxy: 2
		for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
		Object.assign(process.env, env);

		const cmsTwo = await createCms({
			config: defineConfig({ collections: [], trustProxy: 2 }),
			db: ':memory:',
			loadAdmin: captureAdmin,
		});
		expect(process.env.ADDRESS_HEADER).toBe('x-forwarded-for');
		expect(process.env.XFF_DEPTH).toBe('2');
		await runReq(cmsTwo, {
			'x-forwarded-for': '198.51.100.1, , 203.0.113.9, 10.0.0.1',
			'x-forwarded-proto': 'http, https, http',
			'x-forwarded-host': 'spoof.test, cms.test, internal.local',
		});
		expect(seenHeaders['x-forwarded-for']).toBe('198.51.100.1, 203.0.113.9, 10.0.0.1');
		expect(seenHeaders['x-forwarded-proto']).toBe('https');
		cmsTwo.close();
	});

	it('enforces trustProxy on real HTTP requests handled by cms.handler', async () => {
		const run = async (trustProxy: boolean | number, forwardedFor: string) => {
			const cms = await createCms({
				config: defineConfig({ collections: [], trustProxy }),
				db: ':memory:',
				admin: false,
			});
			const server = createServer(cms.handler);
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			try {
				const { port } = server.address() as { port: number };
				const base = `http://127.0.0.1:${port}`;
				const setup = await fetch(`${base}/api/auth/setup`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-forwarded-for': forwardedFor },
					body: JSON.stringify({ email: 'a@example.test', password: 'correct horse' }),
				});
				const { token } = (await setup.json()) as { token: string };
				const log = await (await fetch(`${base}/api/audit`, { headers: { authorization: `Bearer ${token}` } })).json();
				return log.docs[0].ip as string | null;
			} finally {
				await new Promise<void>((resolve) => server.close(() => resolve()));
				cms.close();
			}
		};

		// Even from 127.0.0.1, trustProxy: false ignores X-Forwarded-For
		expect(await run(false, '203.0.113.9')).toBe('127.0.0.1');
		// trustProxy: true uses rightmost hop
		expect(await run(true, '198.51.100.1, 203.0.113.9')).toBe('203.0.113.9');
		// trustProxy: 2 uses 2nd hop from right
		expect(await run(2, '198.51.100.1, 203.0.113.9, 10.0.0.1')).toBe('203.0.113.9');
	});
});
