// The shop in the config: the app boots with it, the orders collection is for admins alone, and the Stripe keys are
// never in any answer.
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig, ordersCollection, productFields, type Collection } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { generateTypes } from './typegen.ts';

const KEY = 'sk_test_zqxj-secret-key-value-1234567890';
const HOOK = 'whsec_zqxj-webhook-secret-value-1234567890';
const env = { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: HOOK };

const products: Collection = {
	slug: 'products',
	useAsTitle: 'title',
	access: { read: 'public' },
	fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR' })],
};
const config = defineConfig({
	collections: [products, ordersCollection({ currency: 'EUR' })],
	shop: {
		products: 'products',
		orders: 'orders',
		currency: 'EUR',
		successUrl: 'https://example.com/thanks',
		cancelUrl: 'https://example.com/cart',
	},
});

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

async function start() {
	const app = await createApp({ config, db: openDb(':memory:'), env });
	apps.push(app);
	const send = async (path: string, as = '', method = 'GET', body?: unknown) => {
		const res = await app.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(as ? { authorization: `Bearer ${as}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		return { status: res.status, text, body: text ? JSON.parse(text) : null };
	};
	const admin = (await send('/api/auth/setup', '', 'POST', { email: 'admin@example.com', password: 'correct horse' }))
		.body.token as string;
	const join = async (role: string) => {
		const invite = await send('/api/users/invites', admin, 'POST', { email: `${role}@example.com`, role });
		return (await send(`/api/auth/invite/${invite.body.token}`, '', 'POST', { password: 'long enough' })).body
			.token as string;
	};
	return { send, admin, join };
}

const order = (over: Record<string, unknown> = {}) => ({
	state: 'paid',
	checkout: 'cs_test_1',
	email: 'buyer@example.com',
	lines: [
		{
			product: 'p1',
			title: 'Print',
			quantity: 2,
			unit: { amount: 1500, currency: 'EUR' },
			total: { amount: 3000, currency: 'EUR' },
		},
	],
	total: { amount: 3000, currency: 'EUR' },
	refunded: { amount: 0, currency: 'EUR' },
	...over,
});

describe('an app with a shop', () => {
	it('boots when the Stripe variables are set, and refuses to when they are not', async () => {
		await expect(
			createApp({ config, db: openDb(':memory:'), env }).then((made) => made.close()),
		).resolves.toBeUndefined();
		await expect(() => createApp({ config, db: openDb(':memory:'), env: {} })).rejects.toThrow(
			/STRIPE_SECRET_KEY \(shop\) is required, but not set[\s\S]*STRIPE_WEBHOOK_SECRET \(shop\) is required/,
		);
		await expect(() => createApp({ config, db: openDb(':memory:'), env: { STRIPE_SECRET_KEY: KEY } })).rejects.toThrow(
			'STRIPE_WEBHOOK_SECRET (shop)',
		);
	});

	it('reads the variables the config names, and needs nothing without a shop', async () => {
		const own = defineConfig({
			collections: config.collections,
			shop: { ...config.shop!, stripe: { secretKeyEnv: 'MY_KEY', webhookSecretEnv: 'MY_HOOK' } },
		});
		await expect(() => createApp({ config: own, db: openDb(':memory:'), env })).rejects.toThrow('MY_KEY (shop)');
		await expect(
			createApp({ config: own, db: openDb(':memory:'), env: { MY_KEY: KEY, MY_HOOK: HOOK } }).then((made) =>
				made.close(),
			),
		).resolves.toBeUndefined();
		await expect(
			createApp({ config: defineConfig({ collections: config.collections }), db: openDb(':memory:'), env: {} }).then(
				(made) => made.close(),
			),
		).resolves.toBeUndefined();
	});

	it('lists the keys as required secrets in the environment, with no value', async () => {
		const { send, admin } = await start();
		const res = await send('/api/configuration/environment', admin);
		expect(res.status).toBe(200);
		const named = (name: string) => res.body.variables.find((v: { name: string }) => v.name === name);
		expect(named('STRIPE_SECRET_KEY')).toMatchObject({
			source: 'shop',
			required: true,
			secret: true,
			set: true,
			valid: true,
		});
		expect(named('STRIPE_WEBHOOK_SECRET')).toMatchObject({ source: 'shop', required: true, secret: true, set: true });
		expect(named('STRIPE_SECRET_KEY')).not.toHaveProperty('value');
		expect(res.text).not.toContain(KEY);
		expect(res.text).not.toContain(HOOK);
	});

	it('never puts the keys or the shop config in what the schema, the types or an editor see', async () => {
		const { send, admin, join } = await start();
		const editor = await join('editor');
		for (const [path, as] of [
			['/api/collections', admin],
			['/api/collections', editor],
			['/api/collections', ''],
			['/api/openapi.json', ''],
			['/api/auth/me', admin],
			['/api/configuration', admin],
		] as const) {
			const res = await send(path, as);
			expect(res.text, path).not.toContain(KEY);
			expect(res.text, path).not.toContain(HOOK);
			expect(res.text, path).not.toContain('successUrl');
		}
		const types = generateTypes(config);
		expect(types).not.toContain(KEY);
		expect(types).toContain('interface Order');
		expect(types).toContain('interface Product');
	});

	it('keeps the orders collection for admins: nobody else reads, searches, filters or changes it', async () => {
		const { send, admin, join } = await start();
		const editor = await join('editor');
		const made = await send('/api/orders', admin, 'POST', order());
		expect(made.status).toBe(201);
		const id = made.body.id as string;
		const key = (await send('/api/keys', admin, 'POST', { name: 'all', access: 'write' })).body.key as string;

		for (const [who, token] of [
			['anonymous', ''],
			['editor', editor],
			['key', key],
		] as const) {
			for (const path of [
				'/api/orders',
				`/api/orders/${id}`,
				`/api/orders/${id}?draft=1`,
				'/api/orders?search=buyer',
				'/api/orders?where[email][eq]=buyer@example.com',
				'/api/orders?sort=email',
				`/api/orders/${id}/versions`,
			]) {
				const res = await send(path, token);
				expect([401, 403], `${who} ${path}`).toContain(res.status);
				expect(res.text, `${who} ${path}`).not.toContain('buyer@example.com');
			}
			expect([401, 403], who).toContain((await send('/api/orders', token, 'POST', order({ checkout: 'x' }))).status);
			expect([401, 403], who).toContain((await send(`/api/orders/${id}`, token, 'PATCH', { note: 'x' })).status);
			expect([401, 403], who).toContain((await send(`/api/orders/${id}`, token, 'DELETE')).status);
		}
		const list = await send('/api/orders?draft=1', admin);
		expect(list.status).toBe(200);
		expect(list.body.docs).toHaveLength(1);
	});

	it('refuses a second order for the same checkout, and one that is not money in the shop currency', async () => {
		const { send, admin } = await start();
		expect((await send('/api/orders', admin, 'POST', order())).status).toBe(201);
		const again = await send('/api/orders', admin, 'POST', order());
		expect(again.status).toBeGreaterThanOrEqual(400);
		expect(again.status).toBeLessThan(500);
		const usd = await send(
			'/api/orders',
			admin,
			'POST',
			order({ checkout: 'cs_test_2', total: { amount: 5, currency: 'USD' } }),
		);
		expect(usd.status).toBe(400);
		expect(usd.body.issues).toHaveProperty(['total.currency']);
		const state = await send('/api/orders', admin, 'POST', order({ checkout: 'cs_test_3', state: 'lost' }));
		expect(state.status).toBe(400);
	});

	it('makes a product with a price, a unique sku and a whole stock', async () => {
		const { send, admin } = await start();
		const price = { amount: 1500, currency: 'EUR' };
		const first = await send('/api/products', admin, 'POST', { title: 'Print', price, sku: 'P-1', stock: 3 });
		expect(first.status).toBe(201);
		expect(first.body).toMatchObject({ price, sku: 'P-1', stock: 3 });
		// a duplicate sku, but not a second product without one
		expect(
			(await send('/api/products', admin, 'POST', { title: 'Copy', price, sku: 'P-1' })).status,
		).toBeGreaterThanOrEqual(400);
		expect((await send('/api/products', admin, 'POST', { title: 'A', price })).status).toBe(201);
		expect((await send('/api/products', admin, 'POST', { title: 'B', price })).status).toBe(201);
		// no price, a negative price, a fractional or negative stock
		const bad = async (data: Record<string, unknown>) =>
			await send('/api/products', admin, 'POST', { title: 'X', price, ...data });
		expect((await send('/api/products', admin, 'POST', { title: 'X' })).status).toBe(400);
		expect((await bad({ price: { amount: -1, currency: 'EUR' } })).status).toBe(400);
		expect((await bad({ stock: 1.5 })).body.issues).toEqual({ stock: ['Must be a whole number'] });
		expect((await bad({ stock: -1 })).status).toBe(400);
		const variants = await bad({
			sku: 'P-2',
			variants: [
				{ name: 'Large', sku: 'P-2-L', price: { amount: 1800, currency: 'EUR' }, stock: 2 },
				{ name: 'Small' },
			],
		});
		expect(variants.status).toBe(201);
		expect(variants.body.variants).toHaveLength(2);
		expect((await bad({ variants: [{ price }] })).status).toBe(400);
		expect((await bad({ variants: [{ name: 'Odd', stock: 0.5 }] })).status).toBe(400);
	});

	it('treats constructor and __proto__ as unknown fields and filters, never as keys', async () => {
		const { send, admin } = await start();
		const bad = await send('/api/products', admin, 'POST', JSON.parse('{"title":"X","__proto__":{"a":1}}'));
		expect(bad.status).toBe(400);
		for (const field of ['constructor', '__proto__']) {
			expect((await send(`/api/orders?sort=${field}`, admin)).status).toBe(400);
			expect((await send(`/api/orders?where[${field}][eq]=1`, admin)).status).toBe(400);
		}
	});
});
