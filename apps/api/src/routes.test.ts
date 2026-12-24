// Every route of the API, and what each answers to a caller without credentials. A route that is added, or one
// that a controller leaves open, shows here; a controller without a guard does not boot at all.
import { Controller, Get } from 'hinojs';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { bootHino } from './engine.ts';
import { defineConfig, ordersCollection, productFields } from '@brace-cms/schema';
import fixture from './fixtures/config.ts';

type Made = Awaited<ReturnType<typeof createApp>>;

/** A config with the parts that add routes of their own: a shop, visitors, flags, forms and an endpoint. */
const full = defineConfig({
	collections: [
		{
			slug: 'products',
			access: { read: 'public' },
			fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR' })],
		},
		ordersCollection({ currency: 'EUR' }),
		{ slug: 'settings', single: true, fields: [{ name: 'name', type: 'text' }] },
	],
	shop: {
		products: 'products',
		orders: 'orders',
		currency: 'EUR',
		successUrl: 'https://example.com/thanks',
		cancelUrl: 'https://example.com/cart',
	},
	visitors: {
		links: {
			verify: 'https://site.example.test/verify?t={token}',
			reset: 'https://site.example.test/reset?t={token}',
			magic: 'https://site.example.test/in?t={token}',
		},
	},
	flags: [{ key: 'banner', type: 'boolean', value: false, public: true }],
	email: { from: 'site@example.com', smtp: { host: 'mail.example.com' } },
	forms: [{ slug: 'contact', label: 'Contact', fields: [{ name: 'email', type: 'email', required: true }] }],
	endpoints: [
		{ method: 'GET', path: '/stats', access: 'public', handler: () => ({ visits: 1 }) },
		{ method: 'POST', path: '/stats/reset', handler: () => undefined },
	],
});
const stripe = {
	STRIPE_SECRET_KEY: 'sk_test_zqxj-secret-key-value-1234567890',
	STRIPE_WEBHOOK_SECRET: 'whsec_zqxj-webhook-secret-value-1234567890',
};
const configs = [
	{ name: 'a content model with every field type', config: fixture, env: {} },
	{ name: 'a shop, visitors, flags, forms and endpoints', config: full, env: stripe },
];

/** The routes that answer, without the middleware in front of them. */
const routesOf = (app: Made) =>
	[
		...new Set(app.routes.filter((route) => route.method !== 'ALL').map((route) => `${route.method} ${route.path}`)),
	].sort();

/** A path of the route table as a request would have it: `/api/keys/:id` is asked as `/api/keys/x`. */
const pathOf = (pattern: string) => pattern.replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, 'x').replace(/\*/g, 'x');

const start = async ({ config, env } = configs[0]) =>
	createApp({ config, db: openDb(':memory:'), env, sendEmail: async () => {} });

// The snapshot was taken when the routes became Hino controllers and answered the same as the plain Hono routers
// before them. A route that is added shows up here, with what a stranger gets from it.
describe.each(configs)('the routes, with $name', (made) => {
	it('are the ones in the snapshot, each with its answer to a caller without credentials', async () => {
		const app = await start(made);
		const seen: string[] = [];
		for (const route of routesOf(app)) {
			const [method, pattern] = route.split(' ');
			// a stream stays open; the tests of realtime cover its routes
			if (pattern.includes('/realtime')) {
				seen.push(route);
				continue;
			}
			const res = await app.request(pathOf(pattern), {
				method,
				headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
				body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
			});
			const type = res.headers.get('content-type') ?? '';
			const body = type.includes('json') ? ((await res.json()) as { error?: unknown }) : undefined;
			seen.push(`${route} -> ${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim());
		}
		expect(seen).toMatchSnapshot();
		await app.close();
	});

	it('answer a path that has no route in the shape of the API, under a collection too', async () => {
		const app = await start(made);
		const slug = made.config.collections[0].slug;
		const seen: string[] = [];
		for (const [method, path] of [
			['GET', '/nowhere'],
			['GET', '/api/nope'],
			['PUT', `/api/${slug}`],
			['PUT', `/api/${slug}/1`],
			['GET', `/api/${slug}/1/nope`],
			['OPTIONS', `/api/${slug}`],
			['GET', `/api/${slug}/`],
			['GET', '/api/nope/1/nope'],
			['PUT', '/api/keys'],
			['PATCH', '/api/media'],
			['GET', '/uploads/x'],
			['GET', '/api'],
		]) {
			const res = await app.request(path, { method });
			seen.push(`${method} ${path} -> ${res.status} ${await res.text()}`);
		}
		expect(seen).toMatchSnapshot();
		await app.close();
	});

	it('answer a refusal, a broken body and a thrown error as { error }', async () => {
		const app = await start(made);
		const refused = await app.request('/api/keys');
		expect([refused.status, await refused.json()]).toEqual([401, { error: 'unauthorized' }]);
		const broken = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{',
		});
		expect(broken.status).toBe(400);
		expect(Object.keys((await broken.json()) as object)).toEqual(['error']);
		await app.close();
	});
});

describe('the second config', () => {
	it('has the routes of each part, so that they are in the snapshot above', async () => {
		const app = await start(configs[1]);
		const routes = routesOf(app);
		for (const route of [
			'POST /api/shop/checkout',
			'POST /api/shop/stripe',
			'GET /api/shop/orders',
			'POST /api/visitors/signup',
			'GET /api/flags',
			'POST /api/forms/:slug',
			'GET /api/stats',
			'POST /api/stats/reset',
			'GET /api/:collection/:id',
		]) {
			expect(routes).toContain(route);
		}
		await app.close();
	});
});

describe('the sign-in routers of brace-auth', () => {
	it('are mounted by Hino, open, and answer before the caller is looked for', async () => {
		const app = await start(configs[1]);
		const mounts = app.mounts();
		expect(mounts.map((mount) => [mount.path, mount.public, mount.guards.length])).toEqual([
			['/api/auth', true, 0],
			['/api/visitors', true, 0],
		]);
		const auth = mounts[0].routes.map((route) => `${route.method} ${route.path}`);
		expect(auth).toContain('POST /api/auth/login');
		expect(auth).toContain('POST /api/auth/two-factor/setup');
		// a token nobody has is refused for the rest of the API, and is none of the middleware's business here:
		// logging out with it is brace-auth's to answer, as it was when the router was mounted first
		const stale = { authorization: 'Bearer nobody-has-this-token' };
		expect((await app.request('/api/keys', { headers: stale })).status).toBe(401);
		expect((await app.request('/api/auth/logout', { method: 'POST', headers: stale })).status).toBe(204);
		expect((await app.request('/api/auth/status', { method: 'HEAD', headers: stale })).status).toBe(200);
		// a path under the router that is not one of its routes is the API's, as before
		expect((await app.request('/api/auth/nope', { headers: stale })).status).toBe(401);
		await app.close();
	});
});

describe('a controller', () => {
	it('without a guard or @Public() stops the boot', async () => {
		@Controller('api/open')
		class OpenController {
			@Get()
			list() {
				return [];
			}
		}
		await expect(bootHino(new Hono(), [OpenController], [])).rejects.toThrow(/OpenController/);
	});
});
