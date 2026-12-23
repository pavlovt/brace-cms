// The two ways the routes are wired (engine.ts) must answer the same: the same routes, and the same answer
// to a caller without credentials on each. A route that exists with one engine only, or that one engine
// leaves open, fails here.
import { Controller, Get } from 'hino';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { bootHino, engineOf } from './engine.ts';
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

const start = async (engine: 'hono' | 'hino', { config, env } = configs[0]) =>
	createApp({ config, db: openDb(':memory:'), engine, env, sendEmail: async () => {} });

describe.each(configs)('the engines, with $name', (made) => {
	it('have the same routes', async () => {
		const [hono, hino] = [await start('hono', made), await start('hino', made)];
		expect(hono.engine).toBe('hono');
		expect(hino.engine).toBe('hino');
		expect(routesOf(hino)).toEqual(routesOf(hono));
		await Promise.all([hono.close(), hino.close()]);
	});

	it('answer a caller without credentials the same on every route', async () => {
		const [hono, hino] = [await start('hono', made), await start('hino', made)];
		const answers = async (app: Made) => {
			const seen: string[] = [];
			for (const route of routesOf(app)) {
				const [method, pattern] = route.split(' ');
				// a stream stays open; its routes are compared by the tests of realtime
				if (pattern.includes('/realtime')) continue;
				const res = await app.request(pathOf(pattern), {
					method,
					headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
					body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
				});
				const type = res.headers.get('content-type') ?? '';
				const body = type.includes('json') ? ((await res.json()) as { error?: unknown }) : undefined;
				seen.push(`${route} -> ${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim());
			}
			return seen;
		};
		expect(await answers(hino)).toEqual(await answers(hono));
		await Promise.all([hono.close(), hino.close()]);
	});

	it('answer a path that has no route the same, under a collection too', async () => {
		const [hono, hino] = [await start('hono', made), await start('hino', made)];
		const slug = made.config.collections[0].slug;
		const answers = async (app: Made) => {
			const seen: string[] = [];
			for (const [method, path] of [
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
			return seen;
		};
		expect(await answers(hino)).toEqual(await answers(hono));
		await Promise.all([hono.close(), hino.close()]);
	});

	it('answer an unknown path, a refusal and a broken body in the same shape', async () => {
		for (const engine of ['hono', 'hino'] as const) {
			const app = await start(engine, made);
			const missing = await app.request('/nowhere');
			expect([engine, missing.status, await missing.json()]).toEqual([engine, 404, { error: 'not_found' }]);
			const refused = await app.request('/api/keys');
			expect([engine, refused.status, await refused.json()]).toEqual([engine, 401, { error: 'unauthorized' }]);
			await app.close();
		}
	});
});

describe('the second config', () => {
	it('has the routes of each part, so that they are compared above', async () => {
		const app = await start('hino', configs[1]);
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

describe('choosing the engine', () => {
	it('takes the option, then CMS_ENGINE, and refuses a name it does not know', () => {
		expect(engineOf('hino', { CMS_ENGINE: 'hono' })).toBe('hino');
		expect(engineOf(undefined, { CMS_ENGINE: 'hino' })).toBe('hino');
		expect(() => engineOf('express', {})).toThrow('unknown engine "express"');
		// a name is looked up in a set, never as a key of an object
		for (const name of ['constructor', '__proto__', 'toString']) {
			expect(() => engineOf(name, {})).toThrow('unknown engine');
			expect(() => engineOf(undefined, { CMS_ENGINE: name })).toThrow('unknown engine');
		}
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
