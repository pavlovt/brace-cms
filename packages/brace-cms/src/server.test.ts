import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createClient } from './client.ts';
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

// what docs/guide/integration.md shows, so the guide and the code can't drift apart
describe('inside an app of your own', () => {
	const posts = defineConfig({
		collections: [{ slug: 'posts', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] }],
	});
	const empty = { docs: [], total: 0 };

	const serve = async (listener: (req: IncomingMessage, res: ServerResponse) => void) => {
		const server = createServer(listener);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as { port: number };
		return {
			base: `http://127.0.0.1:${port}`,
			stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
		};
	};

	it('with node:http, serves the API under /api and the admin everywhere else', async () => {
		const cms = await createCms({ config: posts, db: ':memory:', loadAdmin });
		const { base, stop } = await serve(cms.handler);
		try {
			expect(await (await fetch(`${base}/api/posts`)).json()).toMatchObject(empty);
			expect((await fetch(`${base}/uploads/none/none.jpg`)).status).toBe(404);
			expect(await (await fetch(`${base}/`)).text()).toBe('admin');
			expect(await (await fetch(`${base}/anything/else`)).text()).toBe('admin');
		} finally {
			await stop();
			cms.close();
		}
	});

	it('without the admin, hands every other path to the app (the `next` of Express)', async () => {
		const cms = await createCms({ config: posts, db: ':memory:', admin: false });
		const { base, stop } = await serve((req, res) => cms.handler(req, res, () => res.end('the app')));
		const alone = await serve(cms.handler);
		try {
			expect(await (await fetch(`${base}/api/posts`)).json()).toMatchObject(empty);
			expect(await (await fetch(`${base}/about`)).text()).toBe('the app');
			// a path that only starts like the API's is the app's
			expect(await (await fetch(`${base}/apiary`)).text()).toBe('the app');
			expect((await fetch(`${alone.base}/about`)).status).toBe(404);
		} finally {
			await stop();
			await alone.stop();
			cms.close();
		}
	});

	it('with Hono, mounts the API next to the routes of the app', async () => {
		const cms = await createCms({ config: posts, db: ':memory:', admin: false });
		const app = new Hono();
		app.get('/hello', (c) => c.text('hello'));
		app.route('/', cms.app);
		try {
			expect(await (await app.request('/hello')).text()).toBe('hello');
			expect(await (await app.request('/api/posts')).json()).toMatchObject(empty);
			expect((await app.request('/about')).status).toBe(404);
		} finally {
			cms.close();
		}
	});

	it('with Hono and the admin, sends the paths of the app to Hono and the rest to the handler', async () => {
		const cms = await createCms({ config: posts, db: ':memory:', loadAdmin });
		const app = new Hono();
		app.get('/hello', (c) => c.text('hello'));
		const mine = getRequestListener(app.fetch);
		const { base, stop } = await serve((req, res) => (req.url === '/hello' ? mine(req, res) : cms.handler(req, res)));
		try {
			expect(await (await fetch(`${base}/hello`)).text()).toBe('hello');
			expect(await (await fetch(`${base}/api/posts`)).json()).toMatchObject(empty);
			expect(await (await fetch(`${base}/posts`)).text()).toBe('admin');
		} finally {
			await stop();
			cms.close();
		}
	});

	it('reads content in the same process, with the typed client and no HTTP', async () => {
		const cms = await createCms({ config: posts, db: ':memory:', admin: false });
		const client = createClient({
			url: 'http://cms.internal',
			fetch: async (url, init) => cms.app.request(url, init),
		}) as unknown as { posts: { list: () => Promise<{ docs: unknown[]; total: number }> } };
		try {
			expect(await client.posts.list()).toMatchObject(empty);
		} finally {
			cms.close();
		}
	});
});
