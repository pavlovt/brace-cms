// POST /api/shop/checkout: prices from the published products only, stock that can't be oversold, Stripe called at
// its fixed address with exactly the fields the database gives, and the secret key in no answer or log.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, ordersCollection, productFields, type Collection, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';
import { checkoutLimits, successUrlOf } from './shop.ts';

const KEY = 'sk_test_zqxj-checkout-secret-key-1234567890';
const env = { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: 'whsec_zqxj-webhook-secret-1234567890' };
const START = Date.parse('2026-12-18T10:00:00.000Z');
const MINUTE = 60_000;

const productsWith = (over: Partial<Collection> = {}, currency: string | null = 'EUR'): Collection => ({
	slug: 'products',
	useAsTitle: 'title',
	access: { read: 'public' },
	fields: [{ name: 'title', type: 'text', required: true }, ...productFields(currency ? { currency } : {})],
	...over,
});
const shop = {
	products: 'products',
	orders: 'orders',
	currency: 'EUR',
	successUrl: 'https://shop.example/thanks',
	cancelUrl: 'https://shop.example/cart',
};
const configWith = (over: Partial<Config> = {}, products = productsWith()) =>
	defineConfig({
		// the tests send X-Forwarded-For to be several customers
		trustProxy: true,
		collections: [products, ordersCollection({ currency: 'EUR' })],
		shop,
		...over,
	});

type Sent = { url: string; headers: Headers; form: URLSearchParams };

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
	vi.restoreAllMocks();
});

async function start(config: Config = configWith(), extra: { sendEmail?: (m: Message) => void } = {}) {
	const clock = { now: START };
	const sent: Sent[] = [];
	let made = 0;
	const stripe = {
		reply: (): Response | Promise<Response> => {
			made++;
			return Response.json({ id: `cs_test_${made}`, url: `https://checkout.stripe.com/c/pay/cs_test_${made}` });
		},
	};
	const stripeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		sent.push({
			url: String(input),
			headers: new Headers(init?.headers),
			form: new URLSearchParams(String(init?.body)),
		});
		return stripe.reply();
	}) as typeof fetch;
	const db = openDb(':memory:');
	const app = await createApp({
		config,
		db,
		env,
		stripeFetch,
		now: () => clock.now,
		sendEmail: async (_smtp, message) => extra.sendEmail?.(message),
	});
	apps.push(app);
	const send = async (method: string, path: string, body?: unknown, token = '') => {
		const res = await app.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		return { status: res.status, text, body: text ? JSON.parse(text) : null };
	};
	const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
		.token as string;
	const product = async (data: Record<string, unknown>, publish = true) => {
		const res = await send('POST', `/api/products${publish ? '?publish=1' : ''}`, data, admin);
		expect(res.status, res.text).toBe(201);
		return res.body.id as string;
	};
	let callers = 0;
	const checkout = async (
		body: unknown,
		{
			// a customer of their own each, unless the test names the address, so the limit per address stays out of it
			ip = `10.0.${Math.floor(++callers / 250)}.${(callers % 250) + 1}`,
			token = '',
			type = 'application/json',
			raw,
		}: { ip?: string; token?: string; type?: string; raw?: string } = {},
	) => {
		const res = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: {
				'content-type': type,
				'x-forwarded-for': ip,
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: raw ?? JSON.stringify(body),
		});
		const text = await res.text();
		return { status: res.status, text, headers: res.headers, body: text ? JSON.parse(text) : null };
	};
	const rows = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Record<string, unknown>[];
	return { app, db, clock, sent, stripe, send, admin, product, checkout, rows };
}

const eur = (amount: number) => ({ amount, currency: 'EUR' });
const one = (product: string, quantity = 1, variant?: string) => ({
	items: [{ product, quantity, ...(variant === undefined ? {} : { variant }) }],
});

describe('POST /api/shop/checkout', () => {
	it('opens a Stripe session priced from the database and answers its page, making no order', async () => {
		const { checkout, product, sent, rows, send, admin } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5, sku: 'MUG-1' });
		const res = await checkout(one(mug, 2), { ip: '203.0.113.1' });
		expect(res.status, res.text).toBe(201);
		expect(Object.keys(res.body).sort()).toEqual(['id', 'url']);
		expect(res.body.url).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
		const id = res.body.id as string;

		expect(sent).toHaveLength(1);
		const [call] = sent;
		expect(call.url).toBe('https://api.stripe.com/v1/checkout/sessions');
		expect(call.headers.get('authorization')).toBe(`Bearer ${KEY}`);
		expect(call.headers.get('idempotency-key')).toBe(id);
		expect(call.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
		expect([...call.form.entries()]).toEqual([
			['mode', 'payment'],
			['client_reference_id', id],
			['metadata[checkout]', id],
			['payment_intent_data[metadata][checkout]', id],
			['success_url', 'https://shop.example/thanks?session_id={CHECKOUT_SESSION_ID}'],
			['cancel_url', 'https://shop.example/cart'],
			['expires_at', String(START / 1000 + 31 * 60)],
			['line_items[0][quantity]', '2'],
			['line_items[0][price_data][currency]', 'eur'],
			['line_items[0][price_data][unit_amount]', '1999'],
			['line_items[0][price_data][product_data][name]', 'Mug'],
		]);

		const [row] = rows('SELECT * FROM checkouts');
		expect(row).toMatchObject({
			id,
			session: 'cs_test_1',
			status: 'pending',
			total: 3998,
			currency: 'EUR',
			email: null,
			visitor_id: null,
			ip: '203.0.113.1',
			created_at: new Date(START).toISOString(),
			expires_at: new Date(START + 35 * MINUTE).toISOString(),
		});
		expect(JSON.parse(row.lines as string)).toEqual([
			{ product: mug, title: 'Mug', sku: 'MUG-1', quantity: 2, unit: eur(1999), total: eur(3998) },
		]);
		expect(rows('SELECT checkout_id, product, variant, quantity, expires_at FROM reservations')).toEqual([
			{ checkout_id: id, product: mug, variant: '', quantity: 2, expires_at: row.expires_at },
		]);
		// the order comes from Stripe's webhook alone
		expect((await send('GET', '/api/orders?draft=1', undefined, admin)).body.total).toBe(0);
		// the stock is reserved, not taken: the webhook takes it
		expect((await send('GET', `/api/products/${mug}`)).body.stock).toBe(5);
	});

	it('refuses a price, a total, a currency or a title in the request', async () => {
		const { checkout, product, sent } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		for (const extra of [{ price: eur(1) }, { total: eur(1) }, { currency: 'USD' }, { title: 'Free' }]) {
			const res = await checkout({ ...one(mug), ...extra });
			expect(res.status, JSON.stringify(extra)).toBe(400);
			expect(res.body.issues[Object.keys(extra)[0]]).toEqual(['Unknown field']);
		}
		for (const extra of [{ price: eur(1) }, { unit: eur(1) }, { total: eur(1) }, { currency: 'USD' }, { title: 'x' }]) {
			const res = await checkout({ items: [{ product: mug, quantity: 1, ...extra }] });
			expect(res.status, JSON.stringify(extra)).toBe(400);
			expect(res.body.issues[`items.0.${Object.keys(extra)[0]}`]).toEqual(['Unknown field']);
		}
		expect(sent).toHaveLength(0);
	});

	it('takes only a whole quantity from 1 to 99, and 1 to 20 lines of different products', async () => {
		const { checkout, product, sent, rows } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		for (const quantity of [0, -1, 1.5, '2', 1e9, 100, null, true, [1], { n: 1 }]) {
			const res = await checkout({ items: [{ product: mug, quantity }] });
			expect(res.status, JSON.stringify(quantity)).toBe(400);
			expect(res.body.issues['items.0.quantity'], JSON.stringify(quantity)).toBeDefined();
		}
		for (const raw of ['1e400', '-0.5', '99.0000000000001']) {
			const res = await checkout(null, { raw: `{"items":[{"product":"${mug}","quantity":${raw}}]}` });
			expect(res.status, raw).toBe(400);
		}
		// a missing quantity
		expect((await checkout({ items: [{ product: mug }] })).status).toBe(400);
		expect((await checkout({ items: [] })).status).toBe(400);
		expect((await checkout({ items: 'x' })).status).toBe(400);
		expect((await checkout({})).status).toBe(400);
		expect((await checkout([one(mug)])).status).toBe(400);
		const many = Array.from({ length: checkoutLimits.lines + 1 }, (_, i) => ({ product: `p${i}`, quantity: 1 }));
		expect((await checkout({ items: many })).body.issues.items).toBeDefined();
		const twice = await checkout({
			items: [
				{ product: mug, quantity: 1 },
				{ product: mug, quantity: 2 },
			],
		});
		expect(twice.status).toBe(400);
		expect(twice.body.issues['items.1']).toEqual(['Listed twice: send one line, with the quantity']);
		expect((await checkout({ ...one(mug), email: 'not an address' })).body.issues.email).toBeDefined();
		expect(sent).toHaveLength(0);
		expect(rows('SELECT * FROM checkouts')).toEqual([]);
		// 99 is allowed
		expect((await checkout(one(mug, 99))).status).toBe(201);
	});

	it('sells only published products, at the published price, never a draft, an unpublished or a deleted one', async () => {
		const { checkout, product, send, admin, sent } = await start();
		const draft = await product({ title: 'Draft', price: eur(500) }, false);
		expect(await checkout(one(draft)).then((r) => [r.status, r.body])).toEqual([404, { error: 'not_found', item: 0 }]);

		const gone = await product({ title: 'Gone', price: eur(500) });
		expect((await send('DELETE', `/api/products/${gone}`, undefined, admin)).status).toBeLessThan(300);
		expect((await checkout(one(gone))).status).toBe(404);

		const off = await product({ title: 'Off', price: eur(500) });
		expect((await send('POST', `/api/products/${off}/unpublish`, undefined, admin)).status).toBe(200);
		expect((await checkout(one(off))).status).toBe(404);

		// a cheaper price saved as a draft isn't live yet
		const mug = await product({ title: 'Mug', price: eur(1999) });
		expect((await send('PATCH', `/api/products/${mug}`, { price: eur(1) }, admin)).status).toBe(200);
		const res = await checkout({ items: [{ product: 'missing', quantity: 1 }] });
		expect(res.body).toEqual({ error: 'not_found', item: 0 });
		expect((await checkout(one(mug))).status).toBe(201);
		expect(sent.at(-1)!.form.get('line_items[0][price_data][unit_amount]')).toBe('1999');
	});

	it('refuses a product that is not for sale: no price above 0 in the shop currency', async () => {
		const { checkout, product } = await start(configWith({}, productsWith({}, null)));
		const free = await product({ title: 'Free', price: eur(0) });
		expect((await checkout(one(free))).body).toEqual({ error: 'not_for_sale', item: 0 });
		const dollars = await product({ title: 'Dollars', price: { amount: 100, currency: 'USD' } });
		expect((await checkout(one(dollars))).body).toEqual({ error: 'not_for_sale', item: 0 });
		const dear = await product({ title: 'Dear', price: eur(checkoutLimits.maxTotal) });
		expect((await checkout(one(dear, 2))).body).toEqual({ error: 'total_too_large' });
		const huge = await product({ title: 'Huge', price: eur(Number.MAX_SAFE_INTEGER) });
		expect((await checkout(one(huge, 2))).body).toEqual({ error: 'total_too_large' });
		expect((await checkout(one(dear, 1))).status).toBe(201);
	});

	it('prices a variant at its own price, or the product’s, and counts its own stock', async () => {
		const { checkout, product, sent, rows } = await start();
		const shirt = await product({
			title: 'Shirt',
			price: eur(2000),
			sku: 'SHIRT',
			stock: 0,
			variants: [
				{ name: 'S', stock: 1, sku: 'SHIRT-S' },
				{ name: 'L', price: eur(2500) },
			],
		});
		// a product with variants is bought as one of them
		const bare = await checkout(one(shirt));
		expect(bare.status).toBe(400);
		expect(bare.body.issues['items.0.variant']).toBeDefined();
		expect((await checkout(one(shirt, 1, 'XL'))).body).toEqual({ error: 'not_found', item: 0 });

		const res = await checkout({
			items: [
				{ product: shirt, variant: 'S', quantity: 1 },
				{ product: shirt, variant: 'L', quantity: 3 },
			],
		});
		expect(res.status, res.text).toBe(201);
		const form = sent[0].form;
		expect(form.get('line_items[0][price_data][unit_amount]')).toBe('2000');
		expect(form.get('line_items[0][price_data][product_data][name]')).toBe('Shirt – S');
		expect(form.get('line_items[1][price_data][unit_amount]')).toBe('2500');
		expect(form.get('line_items[1][quantity]')).toBe('3');
		const [row] = rows('SELECT lines, total FROM checkouts');
		expect(row.total).toBe(2000 + 7500);
		const lines = JSON.parse(row.lines as string);
		expect(lines.map((l: Record<string, unknown>) => [l.variant, l.sku, typeof l.variantId])).toEqual([
			['S', 'SHIRT-S', 'string'],
			['L', 'SHIRT', 'string'],
		]);
		// S had one, now held; L isn't counted, so nothing is held for it
		expect(rows('SELECT variant, quantity FROM reservations')).toEqual([{ variant: lines[0].variantId, quantity: 1 }]);
		expect((await checkout(one(shirt, 1, 'S'), { ip: '203.0.113.2' })).body).toEqual({
			error: 'out_of_stock',
			item: 0,
			product: shirt,
			variant: 'S',
		});
		expect((await checkout(one(shirt, 1, 'L'), { ip: '203.0.113.2' })).status).toBe(201);
	});

	it('never sells the last unit twice, also to two checkouts at the same moment', async () => {
		const { checkout, product, rows } = await start();
		const last = await product({ title: 'Last', price: eur(100), stock: 1 });
		const first = await checkout(one(last), { ip: '198.51.100.1' });
		expect(first.status).toBe(201);
		const second = await checkout(one(last), { ip: '198.51.100.2' });
		expect(second.status).toBe(409);
		expect(second.body).toEqual({ error: 'out_of_stock', item: 0, product: last });
		expect(rows('SELECT count(*) AS n FROM checkouts')).toEqual([{ n: 1 }]);

		const two = await product({ title: 'Two', price: eur(100), stock: 2 });
		const together = await Promise.all(
			[1, 2, 3, 4].map((n) => checkout(one(two), { ip: `198.51.100.${10 + n}` }).then((r) => r.status)),
		);
		expect(together.sort()).toEqual([201, 201, 409, 409]);
		// asking for more than is left, in one line
		const many = await product({ title: 'Many', price: eur(100), stock: 3 });
		expect((await checkout(one(many, 4), { ip: '198.51.100.30' })).status).toBe(409);
		expect((await checkout(one(many, 3), { ip: '198.51.100.30' })).status).toBe(201);
	});

	it('frees reserved stock after 35 minutes, while the 31-minute Stripe session is over', async () => {
		const { checkout, product, clock, rows } = await start();
		const last = await product({ title: 'Last', price: eur(100), stock: 1 });
		const first = await checkout(one(last), { ip: '198.51.100.1' });
		expect(first.status).toBe(201);
		clock.now = START + 35 * MINUTE - 1000;
		expect((await checkout(one(last), { ip: '198.51.100.2' })).status).toBe(409);
		clock.now = START + 35 * MINUTE;
		const again = await checkout(one(last), { ip: '198.51.100.2' });
		expect(again.status).toBe(201);
		expect(rows('SELECT id, status, ip FROM checkouts ORDER BY created_at')).toEqual([
			{ id: first.body.id, status: 'expired', ip: null },
			{ id: again.body.id, status: 'pending', ip: '198.51.100.2' },
		]);
		expect(rows('SELECT checkout_id FROM reservations')).toEqual([{ checkout_id: again.body.id }]);
	});

	it('releases the stock and answers 502 when Stripe fails, with the key in no answer and no log', async () => {
		const { checkout, product, stripe, rows } = await start();
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const last = await product({ title: 'Last', price: eur(100), stock: 1 });
		const failures: (() => Response | Promise<Response>)[] = [
			() =>
				Response.json(
					{
						error: { type: 'invalid_request_error', message: `Invalid API Key provided: ${KEY} and sk_live_other123` },
					},
					{ status: 401 },
				),
			() => Response.json({ error: { message: KEY } }, { status: 500 }),
			() => {
				throw new TypeError(`fetch failed for ${KEY}`);
			},
			() => new Response('<html>not json</html>', { status: 200 }),
			() => Response.json({ id: 'cs_test_x' }),
			() => Response.json({ url: 'https://checkout.stripe.com/c/pay/x' }),
			() => Response.json({ id: 'cs_test_x', url: 'http://checkout.stripe.com/c/pay/x' }),
			() => Response.json({ id: 'not a session', url: 'https://checkout.stripe.com/c/pay/x' }),
		];
		for (const [i, failure] of failures.entries()) {
			stripe.reply = failure;
			const res = await checkout(one(last), { ip: `198.51.100.${i + 1}` });
			expect(res.status, String(i)).toBe(502);
			expect(res.body).toEqual({ error: 'payment_provider_error' });
			expect(rows('SELECT * FROM reservations')).toEqual([]);
		}
		expect(rows(`SELECT DISTINCT status, ip FROM checkouts`)).toEqual([{ status: 'failed', ip: null }]);
		const logged = [...errors.mock.calls, ...warnings.mock.calls].map((args) => args.map(String).join(' ')).join('\n');
		expect(logged).toContain('Stripe');
		expect(logged).not.toContain(KEY);
		expect(logged).not.toContain('sk_live_other123');
		expect(logged).not.toContain('zqxj');

		// the unit is free again
		stripe.reply = () => Response.json({ id: 'cs_test_ok', url: 'https://checkout.stripe.com/c/pay/cs_test_ok' });
		const res = await checkout(one(last), { ip: '198.51.100.99' });
		expect(res.status).toBe(201);
		expect(res.text).not.toContain(KEY);
	});

	it('takes the email, a site’s success address with the session in it, tax and shipping from the config', async () => {
		const config = configWith({
			shop: {
				...shop,
				successUrl: 'https://shop.example/thanks?order={CHECKOUT_SESSION_ID}#top',
				tax: true,
				shipping: { countries: ['DE', 'FR'] },
			},
		});
		const { checkout, product, sent, rows } = await start(config);
		const mug = await product({ title: 'Mug', price: eur(1999) });
		expect((await checkout({ ...one(mug), email: 'buyer@example.com' })).status).toBe(201);
		const form = sent[0].form;
		expect(form.get('success_url')).toBe('https://shop.example/thanks?order={CHECKOUT_SESSION_ID}#top');
		expect(form.get('customer_email')).toBe('buyer@example.com');
		expect(form.getAll('shipping_address_collection[allowed_countries][]')).toEqual(['DE', 'FR']);
		expect(form.get('automatic_tax[enabled]')).toBe('true');
		expect(rows('SELECT email FROM checkouts')).toEqual([{ email: 'buyer@example.com' }]);
	});

	it('sends the customer back to the page of their language, with its titles and Stripe page in it', async () => {
		const config = configWith(
			{
				localization: { locales: ['en', 'es', 'xx'] },
				shop: {
					...shop,
					successUrl: 'https://shop.example/{locale}/thanks',
					cancelUrl: 'https://shop.example/{locale}/cart',
				},
			},
			productsWith({
				fields: [
					{ name: 'title', type: 'text', required: true, localized: true },
					...productFields({ currency: 'EUR' }),
				],
			}),
		);
		const { checkout, send, admin, sent, rows } = await start(config);
		const made = await send(
			'POST',
			'/api/products?publish=1&locale=all',
			{ title: { en: 'Mug', es: 'Taza' }, price: eur(1999) },
			admin,
		);
		const mug = made.body.id as string;

		expect((await checkout({ ...one(mug), locale: 'es' })).status).toBe(201);
		expect(sent[0].form.get('success_url')).toBe('https://shop.example/es/thanks?session_id={CHECKOUT_SESSION_ID}');
		expect(sent[0].form.get('cancel_url')).toBe('https://shop.example/es/cart');
		expect(sent[0].form.get('locale')).toBe('es');
		expect(sent[0].form.get('line_items[0][price_data][product_data][name]')).toBe('Taza');
		expect(JSON.parse(rows('SELECT lines FROM checkouts')[0].lines as string)[0].title).toBe('Taza');

		// no locale: the default one, and Stripe picks the page's language itself
		expect((await checkout(one(mug))).status).toBe(201);
		expect(sent[1].form.get('success_url')).toBe('https://shop.example/en/thanks?session_id={CHECKOUT_SESSION_ID}');
		expect(sent[1].form.get('locale')).toBe('en');
		expect(sent[1].form.get('line_items[0][price_data][product_data][name]')).toBe('Mug');

		// a locale the site has, but Stripe doesn't, is left out of what Stripe is sent
		expect((await checkout({ ...one(mug), locale: 'xx' })).status).toBe(201);
		expect(sent[2].form.get('success_url')).toBe('https://shop.example/xx/thanks?session_id={CHECKOUT_SESSION_ID}');
		expect(sent[2].form.has('locale')).toBe(false);

		// a locale the site doesn't have is refused, and nothing is sent to Stripe
		for (const locale of ['fr', 'constructor', '__proto__', 'es/../..', 7, null]) {
			const res = await checkout({ ...one(mug), locale });
			expect(res.status, String(locale)).toBe(400);
		}
		expect(sent).toHaveLength(3);
	});

	it('refuses a locale when the site has no languages', async () => {
		const { checkout, product, sent } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		expect((await checkout({ ...one(mug), locale: 'en' })).status).toBe(400);
		expect(sent).toHaveLength(0);
	});

	it('treats constructor and __proto__ as unknown products, variants and fields, never as keys', async () => {
		const { checkout, product } = await start();
		const shirt = await product({ title: 'Shirt', price: eur(2000), variants: [{ name: 'S' }] });
		for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			expect((await checkout(one(name))).body, name).toEqual({ error: 'not_found', item: 0 });
			expect((await checkout(one(shirt, 1, name))).body, name).toEqual({ error: 'not_found', item: 0 });
		}
		for (const raw of [
			`{"__proto__":{"price":1},"items":[{"product":"${shirt}","variant":"S","quantity":1}]}`,
			`{"constructor":{"prototype":{}},"items":[{"product":"${shirt}","variant":"S","quantity":1}]}`,
			`{"items":[{"product":"${shirt}","variant":"S","quantity":1,"__proto__":{"quantity":1}}]}`,
			`{"items":[{"product":"${shirt}","variant":"S","quantity":1,"constructor":1}]}`,
		]) {
			const res = await checkout(null, { raw, ip: '198.51.100.40' });
			expect(res.status, raw).toBe(400);
			expect(res.body.error).toBe('invalid');
		}
	});

	it('limits the tries per address, but not a site’s server with an API key', async () => {
		const { checkout, send, admin } = await start();
		const ip = '203.0.113.1';
		for (let i = 0; i < checkoutLimits.rate.max; i++) expect((await checkout({}, { ip })).status).toBe(400);
		const refused = await checkout({}, { ip });
		expect(refused.status).toBe(429);
		expect(refused.body).toEqual({ error: 'too_many' });
		expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await checkout({}, { ip: '203.0.113.77' })).status).toBe(400);
		const key = (await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin)).body.key as string;
		for (let i = 0; i < checkoutLimits.rate.max + 2; i++)
			expect((await checkout({}, { token: key, ip })).status).toBe(400);
		for (let i = 0; i < checkoutLimits.rate.max + 2; i++)
			expect((await checkout({}, { token: admin, ip })).status).toBe(400);
	});

	it('caps open checkouts per address, per visitor and in all', async () => {
		const { checkout, product, db, clock } = await start();
		const mug = await product({ title: 'Mug', price: eur(100) });
		const ip = '203.0.113.1';
		for (let i = 0; i < checkoutLimits.perClient; i++) expect((await checkout(one(mug), { ip })).status).toBe(201);
		const refused = await checkout(one(mug), { ip });
		expect(refused.status).toBe(429);
		expect(refused.body).toEqual({ error: 'too_many_pending' });
		expect(Number(refused.headers.get('retry-after'))).toBe(35 * 60);
		expect((await checkout(one(mug), { ip: '203.0.113.2' })).status).toBe(201);

		// as many open as the shop takes, from everywhere
		const insert = db.prepare(
			`INSERT INTO checkouts (id, status, lines, total, currency, created_at, expires_at) VALUES (?, 'pending', '[]', 1, 'EUR', ?, ?)`,
		);
		const later = new Date(clock.now + 10 * MINUTE).toISOString();
		for (let i = 0; i < checkoutLimits.pending; i++) insert.run(`x${i}`, new Date(clock.now).toISOString(), later);
		const busy = await checkout(one(mug), { ip: '203.0.113.3' });
		expect(busy.status).toBe(429);
		expect(busy.body).toEqual({ error: 'too_many_pending' });
		clock.now += 10 * MINUTE;
		expect((await checkout(one(mug), { ip: '203.0.113.3' })).status).toBe(201);
	});

	it('caps how many of one product or variant an address may hold in its open checkouts', async () => {
		const { checkout, product, admin } = await start();
		const max = checkoutLimits.perCustomer;
		const mug = await product({ title: 'Mug', price: eur(100), stock: 100 });
		const ip = '203.0.113.1';
		expect((await checkout(one(mug, max - 4), { ip })).status).toBe(201);
		const over = await checkout(one(mug, 5), { ip });
		expect(over.status).toBe(409);
		expect(over.body).toEqual({ error: 'per_customer_limit', item: 0, product: mug, max });
		expect((await checkout(one(mug, 4), { ip })).status).toBe(201);
		// another address, a product whose stock isn't counted and a site's server are not held to it
		expect((await checkout(one(mug, max), { ip: '203.0.113.2' })).status).toBe(201);
		const pen = await product({ title: 'Pen', price: eur(100) });
		expect((await checkout(one(pen, 99), { ip })).status).toBe(201);
		expect((await checkout(one(mug, 20), { token: admin, ip })).status).toBe(201);
		// each variant on its own
		const shirt = await product({
			title: 'Shirt',
			price: eur(100),
			variants: [
				{ name: 'S', stock: 50 },
				{ name: 'L', stock: 50 },
			],
		});
		const both = {
			items: [
				{ product: shirt, variant: 'S', quantity: max },
				{ product: shirt, variant: 'L', quantity: max },
			],
		};
		expect((await checkout(both, { ip: '203.0.113.3' })).status).toBe(201);
		expect((await checkout(one(shirt, 1, 'S'), { ip: '203.0.113.3' })).body).toEqual({
			error: 'per_customer_limit',
			item: 0,
			product: shirt,
			variant: 'S',
			max,
		});
	});

	it('takes shop.maxPerCustomer, and gives the units back as the checkouts end', async () => {
		const { checkout, product, clock } = await start(configWith({ shop: { ...shop, maxPerCustomer: 2 } }));
		const print = await product({ title: 'Print', price: eur(9000), stock: 20 });
		const ip = '203.0.113.1';
		expect((await checkout(one(print, 3), { ip })).body).toEqual({
			error: 'per_customer_limit',
			item: 0,
			product: print,
			max: 2,
		});
		expect((await checkout(one(print, 2), { ip })).status).toBe(201);
		expect((await checkout(one(print, 1), { ip })).status).toBe(409);
		clock.now += 35 * MINUTE;
		expect((await checkout(one(print, 2), { ip })).status).toBe(201);
	});

	it('counts an IPv6 address by its /64, and an IPv4 address inside IPv6 as itself', async () => {
		const { checkout, product, rows } = await start();
		const mug = await product({ title: 'Mug', price: eur(100), stock: 100 });
		for (let i = 1; i <= checkoutLimits.perClient; i++)
			expect((await checkout(one(mug), { ip: `2001:db8:1:2::${i}` })).status).toBe(201);
		const refused = await checkout(one(mug), { ip: '2001:db8:1:2:ffff:ffff:ffff:ffff' });
		expect(refused.body).toEqual({ error: 'too_many_pending' });
		expect((await checkout(one(mug), { ip: '2001:DB8:1:3::1' })).status).toBe(201);
		// what one /64 holds of a product, too
		expect((await checkout(one(mug, checkoutLimits.perCustomer), { ip: '2001:db8:1:3::2' })).body.error).toBe(
			'per_customer_limit',
		);
		expect(rows('SELECT DISTINCT ip FROM checkouts ORDER BY ip')).toEqual([
			{ ip: '2001:db8:1:2::/64' },
			{ ip: '2001:db8:1:3::/64' },
		]);
		// and the tries: 6 from the first /64 so far
		for (let i = 0; i < checkoutLimits.rate.max - 6; i++)
			expect((await checkout({}, { ip: `2001:db8:1:2:${i + 1}::` })).status).toBe(400);
		expect((await checkout({}, { ip: '2001:db8:1:2::abcd' })).body).toEqual({ error: 'too_many' });
		expect((await checkout({}, { ip: '2001:db8:1:4::1' })).status).toBe(400);

		expect((await checkout(one(mug), { ip: '::ffff:203.0.113.5' })).status).toBe(201);
		expect(rows(`SELECT ip FROM checkouts WHERE ip LIKE '203.%'`)).toEqual([{ ip: '203.0.113.5' }]);
	});

	it('caps open checkouts per IPv6 /48 too, and keeps a share of all of them for signed-in callers', async () => {
		const { checkout, product, db, clock, send, admin } = await start();
		const mug = await product({ title: 'Mug', price: eur(100) });
		// one network of 65536 /64s, each its own customer by the cap per address
		for (let i = 1; i <= checkoutLimits.perNetwork; i++)
			expect((await checkout(one(mug), { ip: `2001:db8:7:${i.toString(16)}::1` })).status, String(i)).toBe(201);
		const refused = await checkout(one(mug), { ip: '2001:db8:7:ffff::1' });
		expect(refused.status).toBe(429);
		expect(refused.body).toEqual({ error: 'too_many_pending' });
		// the next /48, and IPv4 addresses, are not held to it
		expect((await checkout(one(mug), { ip: '2001:db8:8:1::1' })).status).toBe(201);
		expect((await checkout(one(mug), { ip: '203.0.113.9' })).status).toBe(201);

		// strangers together fill all but the share kept for signed-in visitors, keys and users
		const open = (db.prepare(`SELECT count(*) AS n FROM checkouts WHERE status = 'pending'`).get() as { n: number }).n;
		const insert = db.prepare(
			`INSERT INTO checkouts (id, status, lines, total, currency, created_at, expires_at) VALUES (?, 'pending', '[]', 1, 'EUR', ?, ?)`,
		);
		const later = new Date(clock.now + 10 * MINUTE).toISOString();
		const guests = checkoutLimits.pending - checkoutLimits.forMembers;
		for (let i = open; i < guests; i++) insert.run(`x${i}`, new Date(clock.now).toISOString(), later);
		expect((await checkout(one(mug), { ip: '203.0.113.10' })).body).toEqual({ error: 'too_many_pending' });
		const key = (await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin)).body.key as string;
		expect((await checkout(one(mug), { token: key })).status).toBe(201);
		expect((await checkout(one(mug), { token: admin })).status).toBe(201);
		// and not past the cap of all
		for (let i = guests + 2; i < checkoutLimits.pending; i++)
			insert.run(`y${i}`, new Date(clock.now).toISOString(), later);
		expect((await checkout(one(mug), { token: key })).body).toEqual({ error: 'too_many_pending' });
	});

	it('ignores X-Forwarded-For without trustProxy: the connection’s address is the customer’s', async () => {
		const { app, product, rows } = await start(configWith({ trustProxy: false }));
		const mug = await product({ title: 'Mug', price: eur(100) });
		const from = (socket: string, forwarded: string) =>
			app.request(
				'/api/shop/checkout',
				{
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-forwarded-for': forwarded },
					body: JSON.stringify(one(mug)),
				},
				{ incoming: { socket: { remoteAddress: socket } } },
			);
		for (let i = 0; i < checkoutLimits.perClient; i++)
			expect((await from('198.51.100.7', `10.0.0.${i}`)).status).toBe(201);
		const refused = await from('198.51.100.7', '10.0.0.99');
		expect(refused.status).toBe(429);
		expect(await refused.json()).toEqual({ error: 'too_many_pending' });
		expect((await from('198.51.100.8', '10.0.0.1')).status).toBe(201);
		expect(rows('SELECT DISTINCT ip FROM checkouts ORDER BY ip')).toEqual([
			{ ip: '198.51.100.7' },
			{ ip: '198.51.100.8' },
		]);
	});

	it('keeps no address or browser of a guest in the audit log, as a form does not', async () => {
		const { app, checkout, product, rows, admin } = await start();
		const mug = await product({ title: 'Mug', price: eur(100) });
		const res = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', 'user-agent': 'Browser/1.0' },
			body: JSON.stringify(one(mug)),
		});
		expect(res.status).toBe(201);
		expect((await checkout(one(mug), { token: admin, ip: '203.0.113.10' })).status).toBe(201);
		expect(rows(`SELECT actor_type, ip, user_agent FROM audit_log WHERE action = 'shop.checkout' ORDER BY id`)).toEqual(
			[
				{ actor_type: 'anonymous', ip: null, user_agent: null },
				{ actor_type: 'user', ip: '203.0.113.10', user_agent: null },
			],
		);
	});

	it('tells a caller who may not read the stock no more than whether a few are left', async () => {
		const hidden = productsWith();
		hidden.fields = hidden.fields.map((f) =>
			f.name === 'stock' ? { ...f, access: { read: ({ user }) => user !== null } } : f,
		) as Collection['fields'];
		const { checkout, product, send } = await start(configWith({}, hidden));
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		expect(Object.hasOwn((await send('GET', `/api/products/${mug}`)).body, 'stock')).toBe(false);
		// whether n are left, for an n up to what one customer may hold, and nothing above it
		expect((await checkout(one(mug, 4))).body).toEqual({ error: 'out_of_stock', item: 0, product: mug });
		const above = await checkout(one(mug, checkoutLimits.perCustomer + 1));
		expect(above.body).toEqual({ error: 'per_customer_limit', item: 0, product: mug, max: checkoutLimits.perCustomer });
		expect((await checkout(one(mug, 3))).status).toBe(201);
	});

	it('refuses a body that is too large or is not JSON', async () => {
		const { checkout, product } = await start();
		const mug = await product({ title: 'Mug', price: eur(100) });
		const big = await checkout(null, {
			raw: JSON.stringify({ ...one(mug), pad: 'x'.repeat(checkoutLimits.bodyBytes) }),
		});
		expect(big.status).toBe(413);
		const form = await checkout(null, { type: 'text/plain', raw: JSON.stringify(one(mug)) });
		expect(form.status).toBe(415);
		const posted = await checkout(null, {
			type: 'application/x-www-form-urlencoded',
			raw: `items[0][product]=${mug}&items[0][quantity]=1`,
		});
		expect(posted.status).toBe(415);
		expect((await checkout(null, { raw: '{"items":' })).status).toBe(400);
	});

	it('does not exist without a shop in the config', async () => {
		const config = defineConfig({ collections: [productsWith()] });
		const app = await createApp({ config, db: openDb(':memory:') });
		apps.push(app);
		const res = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ items: [{ product: 'p', quantity: 1 }] }),
		});
		expect(res.status).toBe(404);
	});
});

describe('who may check out', () => {
	const members = productsWith({
		access: { read: ({ user, key, visitor }) => !!user || !!key || !!visitor?.verified },
	});
	const config = configWith(
		{
			email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
			visitors: {
				fields: [],
				links: {
					verify: 'https://shop.example/verify?t={token}',
					reset: 'https://shop.example/reset?t={token}',
					magic: 'https://shop.example/in?t={token}',
				},
			},
			collections: [
				members,
				{ slug: 'pages', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] },
				ordersCollection({ currency: 'EUR' }),
			],
		},
		members,
	);

	it('needs the products’ access.read: anonymous and a key for other collections are refused, a member buys', async () => {
		const mails: Message[] = [];
		const { checkout, product, send, admin, sent, rows } = await start(config, { sendEmail: (m) => mails.push(m) });
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		expect((await checkout(one(mug))).body).toEqual({ error: 'not_found', item: 0 });
		const pagesKey = (await send('POST', '/api/keys', { name: 'pages', access: 'read', collections: ['pages'] }, admin))
			.body.key as string;
		expect((await checkout(one(mug), { token: pagesKey })).body).toEqual({ error: 'not_found', item: 0 });
		expect(sent).toHaveLength(0);

		const email = 'vera@example.test';
		await send('POST', '/api/visitors/signup', { email, password: 'visitor-pass-1', profile: {} });
		await new Promise((resolve) => setImmediate(resolve));
		const token = decodeURIComponent(mails.at(-1)?.text.match(/t=([\w%-]+)/)?.[1] ?? '');
		expect((await send('POST', '/api/visitors/verify/confirm', { token, password: 'visitor-pass-1' })).status).toBe(
			200,
		);
		const login = await send('POST', '/api/visitors/login', { email, password: 'visitor-pass-1' });
		const visitor = login.body.token as string;
		const res = await checkout(one(mug), { token: visitor });
		expect(res.status, res.text).toBe(201);
		expect(sent[0].form.get('customer_email')).toBe(email);
		const [row] = rows('SELECT email, visitor_id FROM checkouts');
		expect(row.email).toBe(email);
		expect(typeof row.visitor_id).toBe('string');
		// a visitor is held to what one customer may hold, from any address
		const many = await product({ title: 'Many', price: eur(100), stock: 50 });
		const max = checkoutLimits.perCustomer;
		expect((await checkout(one(many, max), { token: visitor, ip: '198.51.100.40' })).status).toBe(201);
		const more = await checkout(one(many, 1), { token: visitor, ip: '198.51.100.41' });
		expect(more.body).toEqual({ error: 'per_customer_limit', item: 0, product: many, max });
		// a key for every collection reads them, and so may check out
		const allKey = (await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin)).body.key as string;
		expect((await checkout(one(mug), { token: allKey })).status).toBe(201);
		// a visitor's address and browser are not kept with the checkout's audit row; a key's are
		expect(rows(`SELECT ip FROM audit_log WHERE action = 'shop.checkout' ORDER BY id`).map((r) => r.ip)).toEqual([
			null,
			null,
			expect.stringMatching(/^10\./),
		]);
	});

	it('needs the fields of the price, the title and the variants to be readable', async () => {
		const hidden = productsWith();
		hidden.fields = hidden.fields.map((f) =>
			f.name === 'price' ? { ...f, access: { read: ({ user }) => user !== null } } : f,
		) as Collection['fields'];
		const { checkout, product, sent, admin } = await start(configWith({}, hidden));
		const mug = await product({ title: 'Mug', price: eur(1999) });
		expect((await checkout(one(mug))).body).toEqual({ error: 'not_found', item: 0 });
		expect(sent).toHaveLength(0);
		// a user who may read it may check out
		expect((await checkout(one(mug), { token: admin })).status).toBe(201);
	});
});

describe('successUrlOf', () => {
	it('adds the session to the address unless it already places it', () => {
		expect(successUrlOf('https://a.example/thanks')).toBe('https://a.example/thanks?session_id={CHECKOUT_SESSION_ID}');
		expect(successUrlOf('https://a.example/t?x=1')).toBe('https://a.example/t?x=1&session_id={CHECKOUT_SESSION_ID}');
		expect(successUrlOf('https://a.example/t?')).toBe('https://a.example/t?session_id={CHECKOUT_SESSION_ID}');
		expect(successUrlOf('https://a.example/t#done')).toBe('https://a.example/t?session_id={CHECKOUT_SESSION_ID}#done');
		expect(successUrlOf('https://a.example/t/{CHECKOUT_SESSION_ID}')).toBe('https://a.example/t/{CHECKOUT_SESSION_ID}');
	});
});
