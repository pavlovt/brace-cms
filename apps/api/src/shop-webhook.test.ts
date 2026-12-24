// POST /api/shop/stripe: nothing is believed before Stripe's signature over the raw body checks out; an order is made
// once per paid session, with the stock taken from both copies of the product, and refunds only ever raise `refunded`.
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, ordersCollection, productFields, type Collection, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { formatMessage, type Message } from './email.ts';
import { webhookLimits } from './shop-webhook.ts';

const KEY = 'sk_test_zqxj-webhook-test-key-1234567890';
const SECRET = 'whsec_zqxj-webhook-signing-secret-1234567890';
const START = Date.parse('2026-12-18T10:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const products: Collection = {
	slug: 'products',
	useAsTitle: 'title',
	access: { read: 'public' },
	fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR' })],
};
const shop = {
	products: 'products',
	orders: 'orders',
	currency: 'EUR',
	successUrl: 'https://shop.example/thanks',
	cancelUrl: 'https://shop.example/cart',
};
const configWith = (over: Partial<Config> = {}) =>
	defineConfig({ collections: [products, ordersCollection({ currency: 'EUR' })], shop, ...over });
const withEmail = (shopOver: Record<string, unknown> = {}) =>
	configWith({
		email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
		shop: { ...shop, notify: ['owner@shop.example'], ...shopOver },
	});

type Doc = Record<string, any>;
type Checkout = { id: string; session: string; total: number };

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
	vi.restoreAllMocks();
});

const eur = (amount: number) => ({ amount, currency: 'EUR' });
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Stripe's scheme: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`. */
const signatureOf = (body: string, t: number, secret = SECRET) =>
	createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

async function start(
	config: Config = configWith(),
	extra: { key?: string; sendEmail?: (m: Message) => void | Promise<void> } = {},
) {
	const clock = { now: START };
	let made = 0;
	const stripeFetch = (async () => {
		made++;
		return Response.json({ id: `cs_test_${made}`, url: `https://checkout.stripe.com/c/pay/cs_test_${made}` });
	}) as typeof fetch;
	const env: Record<string, string | undefined> = {
		STRIPE_SECRET_KEY: extra.key ?? KEY,
		STRIPE_WEBHOOK_SECRET: SECRET,
	};
	const db = openDb(':memory:');
	const mails: Message[] = [];
	const app = await createApp({
		config,
		db,
		env,
		stripeFetch,
		webhookFetch: (async () => new Response('ok')) as typeof fetch,
		now: () => clock.now,
		sendEmail: async (_smtp, message) => {
			mails.push(message);
			await extra.sendEmail?.(message);
		},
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
	const product = async (data: Record<string, unknown>) => {
		const res = await send('POST', '/api/products?publish=1', data, admin);
		expect(res.status, res.text).toBe(201);
		return res.body.id as string;
	};
	const rows = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Record<string, any>[];
	let callers = 0;
	/** Opens a checkout as a customer would, and gives its id, Stripe session and total. */
	const checkout = async (items: { product: string; quantity: number; variant?: string }[], email?: string) => {
		const res = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.1.0.${++callers}` },
			body: JSON.stringify({ items, ...(email ? { email } : {}) }),
		});
		const body = await res.json();
		expect(res.status, JSON.stringify(body)).toBe(201);
		const [row] = rows('SELECT id, session, total FROM checkouts WHERE id = ?', body.id);
		return row as Checkout;
	};
	/** Tries to check out, and gives the status: a checkout also ends the checkouts whose time is up. */
	const tryCheckout = async (items: { product: string; quantity: number }[]) =>
		(
			await app.request('/api/shop/checkout', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ items }),
			})
		).status;
	/** Sends a body to the webhook, signed with the secret unless the test says otherwise. */
	const deliver = async (
		event: unknown,
		{
			t = Math.floor(clock.now / 1000),
			secret = SECRET,
			header,
			type = 'application/json',
		}: { t?: number; secret?: string; header?: string | null; type?: string } = {},
	) => {
		const raw = typeof event === 'string' ? event : JSON.stringify(event);
		const signature = header === undefined ? `t=${t},v1=${signatureOf(raw, t, secret)}` : header;
		const res = await app.request('/api/shop/stripe', {
			method: 'POST',
			headers: { 'content-type': type, ...(signature === null ? {} : { 'stripe-signature': signature }) },
			body: raw,
		});
		const text = await res.text();
		return { status: res.status, text, headers: res.headers };
	};
	const orders = () =>
		rows('SELECT id, data, published, revision FROM entries WHERE collection = ? ORDER BY created_at', 'orders').map(
			(r) => ({ id: r.id as string, draft: JSON.parse(r.data) as Doc, live: JSON.parse(r.published) as Doc | null }),
		);
	const copies = (id: string) => {
		const [r] = rows('SELECT data, published, revision FROM entries WHERE collection = ? AND id = ?', 'products', id);
		return { draft: JSON.parse(r.data) as Doc, live: JSON.parse(r.published) as Doc, revision: r.revision as number };
	};
	const statusOf = (id: string) => (rows('SELECT status FROM checkouts WHERE id = ?', id)[0]?.status as string) ?? null;
	return {
		app,
		db,
		env,
		clock,
		mails,
		send,
		admin,
		product,
		checkout,
		tryCheckout,
		deliver,
		orders,
		copies,
		rows,
		statusOf,
	};
}

let events = 0;
const eventOf = (type: string, object: unknown, over: Record<string, unknown> = {}) => ({
	id: `evt_test_${++events}`,
	object: 'event',
	api_version: '2025-06-30.basil',
	created: Math.floor(START / 1000),
	livemode: false,
	type,
	data: { object },
	...over,
});
/** A Checkout Session as Stripe sends it, for a checkout of ours. */
const sessionOf = (co: Checkout, over: Record<string, unknown> = {}) => ({
	id: co.session,
	object: 'checkout.session',
	client_reference_id: co.id,
	metadata: { checkout: co.id },
	mode: 'payment',
	status: 'complete',
	payment_status: 'paid',
	currency: 'eur',
	amount_subtotal: co.total,
	amount_total: co.total,
	total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
	customer_details: { email: 'buyer@example.test', name: 'Ada Buyer', address: null },
	payment_intent: `pi_${co.session}`,
	livemode: false,
	...over,
});
const paid = (co: Checkout, over: Record<string, unknown> = {}) =>
	eventOf('checkout.session.completed', sessionOf(co, over));
const refundOf = (paymentIntent: string, amountRefunded: number, over: Record<string, unknown> = {}) =>
	eventOf('charge.refunded', {
		id: `ch_${paymentIntent}`,
		object: 'charge',
		payment_intent: paymentIntent,
		amount: 3998,
		amount_refunded: amountRefunded,
		currency: 'eur',
		refunded: false,
		metadata: {},
		...over,
	});

describe('the signature', () => {
	it('takes a body signed with the webhook secret, and nothing else', async () => {
		const { checkout, product, deliver, orders, clock } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		const event = paid(co);
		const raw = JSON.stringify(event);
		const t = Math.floor(clock.now / 1000);
		const good = signatureOf(raw, t);

		const refused = [
			{ header: null }, // none
			{ header: '' },
			{ header: 'garbage' },
			{ header: `v1=${good}` }, // no time
			{ header: `t=${t}` }, // no signature
			{ header: `t=abc,v1=${good}` },
			{ header: `t=${t},v1=${good.slice(0, 63)}` }, // too short
			{ header: `t=${t},v1=${good}00` }, // too long
			{ header: `t=${t},v1=${'z'.repeat(64)}` }, // not hex
			{ header: `t=${t},v0=${good}` }, // another scheme
			{ header: `t=${t},v1=${'0'.repeat(64)}` },
			{ header: `t=${t},v1=${good.toUpperCase()}x` },
			{ header: `t=${t},v1=${good},`.repeat(200) }, // far too long a header
			{ secret: 'whsec_another-endpoint-secret' }, // a valid signature of another secret
			{ t: t - webhookLimits.toleranceSeconds - 1 }, // too old
			{ t: t + webhookLimits.toleranceSeconds + 1 }, // from the future
		];
		for (const how of refused) {
			const res = await deliver(event, how);
			expect(res.status, JSON.stringify(how)).toBe(400);
			expect(JSON.parse(res.text)).toEqual({ error: 'invalid_signature' });
		}
		// the body changed after it was signed
		const tampered = raw.replace(`"amount_total":${co.total}`, '"amount_total":1');
		expect((await deliver(tampered, { header: `t=${t},v1=${good}` })).status).toBe(400);
		// the time changed after it was signed
		expect((await deliver(raw, { header: `t=${t + 1},v1=${good}` })).status).toBe(400);
		expect(orders()).toHaveLength(0);

		// within the tolerance either way, and any one of several v1 signatures (as while a secret is rolled)
		const early = await deliver(event, { t: t - webhookLimits.toleranceSeconds + 5 });
		expect(early.status, early.text).toBe(200);
		const several = `t=${t},v1=${'0'.repeat(64)},v0=${good},v1=${good}`;
		expect((await deliver(event, { header: several })).status).toBe(200);
		expect(orders()).toHaveLength(1);
	});

	it('refuses everything when the webhook secret is not set', async () => {
		const { checkout, product, deliver, orders, env } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		env.STRIPE_WEBHOOK_SECRET = '';
		expect((await deliver(paid(co), { secret: '' })).status).toBe(400);
		delete env.STRIPE_WEBHOOK_SECRET;
		expect((await deliver(paid(co))).status).toBe(400);
		expect(orders()).toHaveLength(0);
	});

	it('refuses a body over the limit before reading it all', async () => {
		const { deliver } = await start();
		const big = JSON.stringify({ type: 'charge.refunded', pad: 'x'.repeat(webhookLimits.bodyBytes) });
		const res = await deliver(big);
		expect(res.status).toBe(413);
	});

	it('refuses an event of the other mode than the secret key', async () => {
		const { checkout, product, deliver, orders } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		// a test key takes test events only, with the flag on the event and, when there, on its object
		for (const over of [{ livemode: true }, { livemode: 'false' }, { livemode: undefined }, { livemode: null }]) {
			const res = await deliver(eventOf('checkout.session.completed', sessionOf(co), over));
			expect(res.status, JSON.stringify(over)).toBe(400);
		}
		expect((await deliver(paid(co, { livemode: true }))).status).toBe(400);
		expect(orders()).toHaveLength(0);
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()).toHaveLength(1);

		// a live key takes live events only
		const liveShop = await start(configWith(), { key: 'rk_live_zqxj-restricted-key-1234567890' });
		const mug2 = await liveShop.product({ title: 'Mug', price: eur(1999) });
		const co3 = await liveShop.checkout([{ product: mug2, quantity: 1 }]);
		expect((await liveShop.deliver(eventOf('checkout.session.completed', sessionOf(co3)))).status).toBe(400);
		expect(liveShop.orders()).toHaveLength(0);
		const ok = await liveShop.deliver(
			eventOf('checkout.session.completed', sessionOf(co3, { livemode: true }), { livemode: true }),
		);
		expect(ok.status, ok.text).toBe(200);
		expect(liveShop.orders()).toHaveLength(1);
	});

	it('does not exist without a shop in the config', async () => {
		const app = await createApp({ config: defineConfig({ collections: [products] }), db: openDb(':memory:') });
		apps.push(app);
		const raw = JSON.stringify(eventOf('checkout.session.completed', {}));
		const t = Math.floor(Date.now() / 1000);
		const res = await app.request('/api/shop/stripe', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${signatureOf(raw, t)}` },
			body: raw,
		});
		expect(res.status).toBe(404);
	});

	it('never shows the secrets or the signature in an answer or a log line', async () => {
		const logged: string[] = [];
		for (const level of ['log', 'info', 'warn', 'error'] as const)
			vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
				logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(' '));
			});
		const { checkout, product, deliver, clock } = await start(withEmail(), {
			sendEmail: () => {
				throw new Error('smtp down');
			},
		});
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 2 });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		const co2 = await checkout([{ product: mug, quantity: 1 }]);
		const t = Math.floor(clock.now / 1000);
		const answers = [
			await deliver(paid(co), { secret: 'whsec_wrong' }),
			await deliver(paid(co), { header: `t=${t},v1=${signatureOf('{}', t)}` }),
			await deliver('{not json'),
			await deliver(eventOf('checkout.session.completed', sessionOf(co), { livemode: true })),
			await deliver(paid(co, { amount_subtotal: 1 })),
			await deliver(paid(co2)),
		];
		await tick();
		const everything = [...answers.map((a) => a.text + JSON.stringify([...a.headers])), ...logged].join('\n');
		expect(everything).not.toContain(SECRET);
		expect(everything).not.toContain(KEY);
		expect(everything).not.toContain(signatureOf(JSON.stringify(paid(co)), t));
		expect(everything).not.toMatch(/whsec_|sk_test_|sk_live_/);
	});
});

describe('checkout.session.completed', () => {
	it('makes one published order from the checkout, takes the stock and frees the reservation', async () => {
		const { checkout, product, deliver, orders, copies, rows, send, admin, statusOf } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5, sku: 'MUG-1' });
		const pen = await product({ title: 'Pen', price: eur(250) }); // stock not counted
		const co = await checkout([
			{ product: mug, quantity: 2 },
			{ product: pen, quantity: 3 },
		]);
		const penBefore = copies(pen);
		const event = paid(co, {
			amount_total: co.total + 500 + 120,
			total_details: { amount_discount: 0, amount_shipping: 500, amount_tax: 120 },
			customer_details: { email: 'ada@example.test', name: 'Ada Lovelace', address: { country: 'GB' } },
			collected_information: {
				shipping_details: {
					name: 'Ada Lovelace',
					address: { line1: '12 St James Sq', line2: null, city: 'London', postal_code: 'SW1Y', country: 'GB' },
				},
			},
		});
		const res = await deliver(event);
		expect(res.status, res.text).toBe(200);
		expect(JSON.parse(res.text)).toEqual({ received: true });

		const [order] = orders();
		expect(order.live).toEqual(order.draft);
		const { lines, ...rest } = order.draft;
		expect(rest).toEqual({
			state: 'paid',
			checkout: co.session,
			paymentIntent: `pi_${co.session}`,
			email: 'ada@example.test',
			name: 'Ada Lovelace',
			shippingAddress: {
				name: 'Ada Lovelace',
				address: { line1: '12 St James Sq', city: 'London', postal_code: 'SW1Y', country: 'GB' },
			},
			total: eur(co.total + 620),
			tax: eur(120),
			shippingCost: eur(500),
			refunded: eur(0),
		});
		expect(lines.map(({ id, ...line }: Doc) => (expect(typeof id).toBe('string'), line))).toEqual([
			{ product: mug, title: 'Mug', sku: 'MUG-1', quantity: 2, unit: eur(1999), total: eur(3998) },
			{ product: pen, title: 'Pen', quantity: 3, unit: eur(250), total: eur(750) },
		]);
		// the order is an ordinary entry: published, with its history
		const read = await send('GET', `/api/orders/${order.id}?draft=1`, undefined, admin);
		expect(read.body.status).toBe('published');
		expect(rows('SELECT kind FROM versions WHERE collection = ? AND entry_id = ?', 'orders', order.id)).toHaveLength(2);

		expect(copies(mug).draft.stock).toBe(3);
		expect(copies(mug).live.stock).toBe(3);
		expect((await send('GET', `/api/products/${mug}`)).body.stock).toBe(3);
		expect((await send('GET', `/api/products/${mug}?draft=1`, undefined, admin)).body.status).toBe('published');
		// a product whose stock isn't counted is not written at all
		expect(copies(pen)).toEqual(penBefore);

		expect(rows('SELECT * FROM reservations')).toEqual([]);
		expect(statusOf(co.id)).toBe('completed');
		expect(rows('SELECT payment_intent, order_id, completed_at FROM checkouts WHERE id = ?', co.id)[0]).toEqual({
			payment_intent: `pi_${co.session}`,
			order_id: order.id,
			completed_at: new Date(START).toISOString(),
		});
		const [audit] = rows(`SELECT actor, details FROM audit_log WHERE action = 'shop.order'`);
		expect(audit.actor).toBe('Stripe');
		expect(JSON.parse(audit.details)).toEqual({
			checkout: co.id,
			session: co.session,
			order: order.id,
			total: co.total + 620,
			currency: 'EUR',
			event: event.id,
		});
	});

	it('takes the stock of a product that holds a text of spaces from before it counted as missing', async () => {
		const { checkout, product, deliver, orders, copies, db } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		db.prepare(
			"UPDATE entries SET data = json_set(data, '$.title', '  '), published = json_set(published, '$.title', '  ') WHERE id = ?",
		).run(mug);
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(copies(mug).live).toMatchObject({ stock: 3, title: '  ' });
		expect(copies(mug).draft).toMatchObject({ stock: 3 });
	});

	it('makes one order however often and however at once the event comes', async () => {
		const { checkout, product, deliver, orders, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		const event = paid(co);
		const twice = await Promise.all([deliver(event), deliver(event), deliver({ ...event, id: 'evt_other' })]);
		expect(twice.map((r) => r.status)).toEqual([200, 200, 200]);
		expect(orders()).toHaveLength(1);
		expect(copies(mug).live.stock).toBe(3);
		// a retry days later, re-signed by Stripe
		expect((await deliver(event)).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(copies(mug).live.stock).toBe(3);
		// the async event for the same session doesn't make another either
		expect((await deliver(eventOf('checkout.session.async_payment_succeeded', sessionOf(co)))).status).toBe(200);
		expect(orders()).toHaveLength(1);
	});

	it('makes the order of a payment that comes after the reservation ended, never taking the stock below 0', async () => {
		const mails: Message[] = [];
		const { checkout, product, deliver, orders, copies, clock, statusOf } = await start(withEmail(), {
			sendEmail: (m) => void mails.push(m),
		});
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		const late = await checkout([{ product: mug, quantity: 2 }]);
		clock.now += 40 * MINUTE;
		// the reservation has ended, so another customer takes all 3
		const other = await checkout([{ product: mug, quantity: 3 }]);
		expect(statusOf(late.id)).toBe('expired');
		expect((await deliver(paid(other))).status).toBe(200);
		expect(copies(mug).live.stock).toBe(0);
		// the money of the first was taken all the same
		const res = await deliver(paid(late));
		expect(res.status, res.text).toBe(200);
		expect(statusOf(late.id)).toBe('completed');
		const all = orders();
		expect(all).toHaveLength(2);
		expect(all[0].draft.note).toBeUndefined();
		expect(all[1].draft.note).toBe('Oversold: Mug short by 2');
		expect(copies(mug).live.stock).toBe(0);
		expect(copies(mug).draft.stock).toBe(0);
		await tick();
		const notice = mails.filter((m) => m.to.includes('owner@shop.example')).at(-1)!;
		expect(notice.text).toContain('Oversold: Mug short by 2');
	});

	it('notes an amount Stripe took that differs from the checkout, and tells the owner', async () => {
		const mails: Message[] = [];
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { checkout, product, deliver, orders } = await start(withEmail(), { sendEmail: (m) => void mails.push(m) });
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		const res = await deliver(paid(co, { amount_subtotal: 999, amount_total: 999 }));
		expect(res.status).toBe(200);
		const [order] = orders();
		expect(order.draft.state).toBe('paid');
		expect(order.draft.total).toEqual(eur(999));
		expect(order.draft.note).toBe('Amount mismatch: the checkout came to €19.99, Stripe’s subtotal is €9.99');
		await tick();
		expect(mails.find((m) => m.to.includes('owner@shop.example'))?.text).toContain('Amount mismatch');
		expect(errors.mock.calls.flat().join(' ')).toContain('Amount mismatch');

		const usd = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(usd, { currency: 'usd' }))).status).toBe(200);
		expect(orders()[1].draft.note).toContain('Amount mismatch');
	});

	it('takes the stock of the variant bought, from the published copy and the draft alike', async () => {
		const { checkout, product, deliver, copies, send, admin } = await start();
		const shirt = await product({
			title: 'Shirt',
			price: eur(2500),
			stock: 100,
			variants: [
				{ name: 'S', stock: 4 },
				{ name: 'L', stock: 5 },
				{ name: 'XL' }, // not counted
			],
		});
		// a change saved but not published: the draft has another title and its own stock
		const before = copies(shirt);
		const draft = structuredClone(before.draft);
		draft.title = 'Shirt (new)';
		draft.variants[1].stock = 9;
		expect((await send('PATCH', `/api/products/${shirt}`, draft, admin)).status).toBe(200);
		const co = await checkout([
			{ product: shirt, variant: 'L', quantity: 2 },
			{ product: shirt, variant: 'XL', quantity: 7 },
		]);
		expect((await deliver(paid(co))).status).toBe(200);
		const after = copies(shirt);
		expect(after.live.title).toBe('Shirt');
		expect(after.live.stock).toBe(100);
		expect(after.live.variants.map((v: Doc) => v.stock)).toEqual([4, 3, undefined]);
		expect(after.draft.title).toBe('Shirt (new)');
		expect(after.draft.stock).toBe(100);
		expect(after.draft.variants.map((v: Doc) => v.stock)).toEqual([4, 7, undefined]);
		expect(after.revision).toBeGreaterThan(before.revision);
		// still a published entry with unpublished changes
		expect((await send('GET', `/api/products/${shirt}?draft=1`, undefined, admin)).body.status).toBe('changed');
		expect((await send('GET', `/api/products/${shirt}`)).body.variants[1].stock).toBe(3);
	});

	it('fires the webhooks of a published entry for the order, and keeps the order away from strangers', async () => {
		const { checkout, product, deliver, orders, send, admin, rows } = await start();
		const hook = await send(
			'POST',
			'/api/webhooks',
			{ name: 'sync', url: 'https://hooks.example/orders', events: ['entry.publish'] },
			admin,
		);
		expect(hook.status, hook.text).toBe(201);
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 2 });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		const [order] = orders();
		const payloads = rows(`SELECT payload FROM webhook_deliveries WHERE event = 'entry.publish'`).map((r) =>
			JSON.parse(r.payload),
		);
		expect(payloads.some((p) => p.collection === 'orders' && p.id === order.id)).toBe(true);
		expect(payloads.some((p) => p.collection === 'products' && p.id === mug)).toBe(true);
		// a webhook has no reader the orders' read rule could let in: it hears of the order, without the customer
		expect(payloads.find((p) => p.collection === 'orders')).toMatchObject({ id: order.id, entry: null });
		expect(payloads.filter((p) => p.collection === 'products').at(-1)).toMatchObject({
			entry: { title: 'Mug', stock: 1 },
		});
		const sent = rows(`SELECT payload FROM webhook_deliveries`)
			.map((r) => r.payload)
			.join('\n');
		for (const secret of ['buyer@example.test', 'pi_', 'Ada Buyer']) expect(sent).not.toContain(secret);

		for (const path of [
			'/api/orders',
			`/api/orders/${order.id}`,
			`/api/orders?where[email][equals]=buyer@example.test`,
		]) {
			const res = await send('GET', path);
			expect(res.status, path).toBe(401);
			expect(res.text).not.toContain('buyer@example.test');
		}
		const key = (await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin)).body.key as string;
		const byKey = await send('GET', `/api/orders/${order.id}`, undefined, key);
		expect([403, 404]).toContain(byKey.status);
		expect(byKey.text).not.toContain('buyer@example.test');
	});

	it('makes no order from a checkout call or the page Stripe returns to', async () => {
		const { checkout, product, orders, app } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		await app.request(`/api/shop/checkout?session_id=${co.session}`);
		await app.request('/api/shop/stripe');
		expect(orders()).toHaveLength(0);
	});

	it('finds the checkout by its own id when the server stopped before saving the session', async () => {
		const { checkout, product, deliver, orders, copies, rows, statusOf, db } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		const other = await checkout([{ product: mug, quantity: 1 }]);
		// as when the process died between Stripe's answer and the write of its session
		db.prepare('UPDATE checkouts SET session = NULL WHERE id = ?').run(co.id);
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(orders()[0].draft.checkout).toBe(co.session);
		expect(statusOf(co.id)).toBe('completed');
		expect(rows('SELECT session FROM checkouts WHERE id = ?', co.id)[0].session).toBe(co.session);
		expect(copies(mug).live.stock).toBe(3);
		// a session never takes over a checkout that has one of its own
		const stranger = paid({ ...other, session: 'cs_test_stranger' });
		expect((await deliver(stranger)).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(statusOf(other.id)).toBe('pending');
		expect(rows('SELECT session FROM checkouts WHERE id = ?', other.id)[0].session).toBe(other.session);
	});
});

describe('when a write is refused', () => {
	it('still makes the order when a product’s hook refuses the stock, and says so', async () => {
		let locked = false;
		const guarded: Collection = {
			...products,
			hooks: {
				beforeChange: [
					{ name: 'lock', handler: ({ data, cancel }) => (locked ? cancel('Stock is counted by hand') : data) },
				],
			},
		};
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { checkout, product, deliver, orders, copies, statusOf } = await start(
			configWith({ collections: [guarded, ordersCollection({ currency: 'EUR' })] }),
		);
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		locked = true;
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(orders()[0].draft.note).toBe('Stock not taken: the products could not be saved (cancelled)');
		expect(copies(mug).live.stock).toBe(5);
		expect(statusOf(co.id)).toBe('completed');
		expect(errors.mock.calls.flat().join(' ')).toContain('Stock not taken');
	});

	it('never makes the order without the stock when the product keeps changing: Stripe tries again', async () => {
		let jam: (() => void) | null = null;
		const busy: Collection = {
			...products,
			hooks: { beforeChange: [{ name: 'busy', handler: ({ data }) => (jam?.(), data) }] },
		};
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { checkout, product, deliver, orders, copies, rows, statusOf, db } = await start(
			configWith({ collections: [busy, ordersCollection({ currency: 'EUR' })] }),
		);
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		const held = rows('SELECT * FROM reservations');
		// someone else saves the product every time the shop's write is about to go in
		jam = () => db.prepare('UPDATE entries SET revision = revision + 1 WHERE id = ?').run(mug);
		const res = await deliver(paid(co));
		expect(res.status).toBe(500);
		expect(orders()).toHaveLength(0);
		expect(statusOf(co.id)).toBe('pending');
		expect(rows('SELECT * FROM reservations')).toEqual(held);
		expect(copies(mug).live.stock).toBe(5);
		// Stripe's next try, once it is quiet, makes the order and takes the stock
		jam = null;
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(orders()[0].draft.note).toBeUndefined();
		expect(copies(mug).live.stock).toBe(3);
		expect(statusOf(co.id)).toBe('completed');
	});

	it('saves the order when the orders collection asks for more than the shop fills in, and says so', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const strict = ordersCollection({
			currency: 'EUR',
			fields: [{ name: 'invoice', type: 'text', required: true }],
		});
		const { checkout, product, deliver, orders } = await start(configWith({ collections: [products, strict] }));
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		const [order] = orders();
		expect(order.draft).toMatchObject({ state: 'paid', checkout: co.session, total: eur(1999) });
		expect(order.draft.note).toBe('Saved without passing the orders collection’s checks: invoice');
	});

	it('puts the checkout back when an after hook undoes the order, so that Stripe tries again', async () => {
		let down = true;
		const hooked: Collection = {
			...ordersCollection({ currency: 'EUR' }),
			hooks: {
				afterChange: [
					{
						name: 'erp',
						onError: 'abort',
						handler: () => {
							if (down) throw new Error('the ERP is down');
						},
					},
				],
			},
		};
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { checkout, product, deliver, orders, copies, rows, statusOf } = await start(
			configWith({ collections: [products, hooked] }),
		);
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		const held = rows('SELECT * FROM reservations');
		expect((await deliver(paid(co))).status).toBe(500);
		expect(orders()).toHaveLength(0);
		expect(statusOf(co.id)).toBe('pending');
		expect(rows('SELECT * FROM reservations')).toEqual(held);
		expect(copies(mug).live.stock).toBe(5);
		down = false;
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(copies(mug).live.stock).toBe(3);
		expect(statusOf(co.id)).toBe('completed');
	});
});

describe('payments that take time, and sessions that end', () => {
	it('waits while unpaid, makes the order when the payment succeeds, none when it fails', async () => {
		const { checkout, product, deliver, orders, copies, rows, statusOf } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		expect((await deliver(paid(co, { payment_status: 'unpaid' }))).status).toBe(200);
		expect(orders()).toHaveLength(0);
		expect(statusOf(co.id)).toBe('processing');
		expect(copies(mug).live.stock).toBe(5);
		// an async event that isn't paid yet doesn't make one either
		const unpaid = eventOf('checkout.session.async_payment_succeeded', sessionOf(co, { payment_status: 'unpaid' }));
		expect((await deliver(unpaid)).status).toBe(200);
		expect(orders()).toHaveLength(0);
		const ok = await deliver(eventOf('checkout.session.async_payment_succeeded', sessionOf(co)));
		expect(ok.status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(copies(mug).live.stock).toBe(3);

		const failing = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(failing, { payment_status: 'unpaid' }))).status).toBe(200);
		const failed = await deliver(
			eventOf('checkout.session.async_payment_failed', sessionOf(failing, { payment_status: 'unpaid' })),
		);
		expect(failed.status).toBe(200);
		expect(statusOf(failing.id)).toBe('failed');
		expect(rows('SELECT * FROM reservations WHERE checkout_id = ?', failing.id)).toEqual([]);
		expect(orders()).toHaveLength(1);
		expect(copies(mug).live.stock).toBe(3);
	});

	it('holds the stock of a payment that takes days past the 35 minutes, until it succeeds', async () => {
		const { checkout, tryCheckout, product, deliver, orders, copies, rows, statusOf, clock } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		const res = await deliver(paid(co, { payment_status: 'unpaid' }));
		expect(res.status, res.text).toBe(200);
		expect(statusOf(co.id)).toBe('processing');
		const [audit] = rows(`SELECT details FROM audit_log WHERE action = 'shop.checkout_processing'`);
		expect(JSON.parse(audit.details)).toMatchObject({ session: co.session });
		// days later, with the sweep of each checkout run meanwhile, the 2 are still held for it
		clock.now += 3 * DAY;
		expect(await tryCheckout([{ product: mug, quantity: 2 }])).toBe(409);
		expect(statusOf(co.id)).toBe('processing');
		expect(rows('SELECT quantity FROM reservations WHERE checkout_id = ?', co.id)).toEqual([{ quantity: 2 }]);
		// the bank pays: the order, and no oversold
		expect((await deliver(eventOf('checkout.session.async_payment_succeeded', sessionOf(co)))).status).toBe(200);
		expect(orders()).toHaveLength(1);
		expect(orders()[0].draft.note).toBeUndefined();
		expect(copies(mug).live.stock).toBe(1);
		expect(statusOf(co.id)).toBe('completed');
		expect(rows('SELECT * FROM reservations')).toEqual([]);
	});

	it('frees the stock of a payment that takes days when it fails, or after 14 days', async () => {
		const { checkout, tryCheckout, product, deliver, orders, copies, rows, statusOf, clock } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		const failing = await checkout([{ product: mug, quantity: 2 }]);
		expect((await deliver(paid(failing, { payment_status: 'unpaid' }))).status).toBe(200);
		clock.now += DAY;
		const failed = eventOf('checkout.session.async_payment_failed', sessionOf(failing, { payment_status: 'unpaid' }));
		expect((await deliver(failed)).status).toBe(200);
		expect(statusOf(failing.id)).toBe('failed');
		expect(rows('SELECT * FROM reservations WHERE checkout_id = ?', failing.id)).toEqual([]);

		const slow = await checkout([{ product: mug, quantity: 3 }]);
		expect((await deliver(paid(slow, { payment_status: 'unpaid' }))).status).toBe(200);
		clock.now += 14 * DAY - MINUTE;
		expect(await tryCheckout([{ product: mug, quantity: 1 }])).toBe(409);
		expect(statusOf(slow.id)).toBe('processing');
		clock.now += MINUTE;
		expect(await tryCheckout([{ product: mug, quantity: 3 }])).toBe(201);
		expect(statusOf(slow.id)).toBe('expired');
		expect(orders()).toHaveLength(0);
		expect(copies(mug).live.stock).toBe(3);
	});

	it('lets a database made before processing checkouts have them, keeping its checkouts and reservations', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-shop-'));
		const path = join(dir, 'old.db');
		try {
			const old = new DatabaseSync(path);
			old.exec(`
				PRAGMA foreign_keys = ON;
				CREATE TABLE checkouts (
					id TEXT PRIMARY KEY,
					session TEXT UNIQUE,
					status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'expired', 'failed')),
					site TEXT,
					email TEXT,
					visitor_id TEXT,
					ip TEXT,
					lines TEXT NOT NULL CHECK (json_valid(lines)),
					total INTEGER NOT NULL,
					currency TEXT NOT NULL,
					payment_intent TEXT,
					order_id TEXT,
					created_at TEXT NOT NULL,
					expires_at TEXT NOT NULL,
					completed_at TEXT
				);
				CREATE INDEX checkouts_status ON checkouts (status, expires_at);
				CREATE TABLE reservations (
					checkout_id TEXT NOT NULL REFERENCES checkouts (id) ON DELETE CASCADE,
					product TEXT NOT NULL,
					variant TEXT NOT NULL DEFAULT '',
					quantity INTEGER NOT NULL CHECK (quantity > 0),
					expires_at TEXT NOT NULL,
					PRIMARY KEY (checkout_id, product, variant)
				);
				INSERT INTO checkouts (id, session, status, lines, total, currency, created_at, expires_at)
					VALUES ('c1', 'cs_test_old', 'pending', '[]', 100, 'EUR', '2026-12-18T10:00:00.000Z', '2026-12-18T10:35:00.000Z');
				INSERT INTO reservations (checkout_id, product, quantity, expires_at) VALUES ('c1', 'p1', 2, '2026-12-18T10:35:00.000Z');
			`);
			old.close();
			const db = openDb(path);
			try {
				db.prepare(`UPDATE checkouts SET status = 'processing' WHERE id = 'c1'`).run();
				expect(db.prepare('SELECT id, session, status FROM checkouts').all()).toEqual([
					{ id: 'c1', session: 'cs_test_old', status: 'processing' },
				]);
				expect(db.prepare('SELECT checkout_id, quantity FROM reservations').all()).toEqual([
					{ checkout_id: 'c1', quantity: 2 },
				]);
				expect(() => db.prepare(`UPDATE checkouts SET status = 'other' WHERE id = 'c1'`).run()).toThrow();
				const indexes = db
					.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'checkouts'`)
					.all();
				expect(indexes.map((i) => i.name)).toEqual(expect.arrayContaining(['checkouts_status', 'checkouts_ip']));
				// the reservations still belong to it
				db.prepare(`DELETE FROM checkouts WHERE id = 'c1'`).run();
				expect(db.prepare('SELECT * FROM reservations').all()).toEqual([]);
				expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
			} finally {
				db.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('gives a database of 0.39 the record of what was charged, taken and put back, empty for its old checkouts', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-shop-'));
		const path = join(dir, 'old.db');
		try {
			const made = openDb(path);
			made.exec('DROP INDEX checkouts_order');
			// as 0.39 made the table: rebuilt without the three columns
			made.exec(`
				CREATE TABLE checkouts_old AS SELECT id, session, status, site, email, visitor_id, ip, lines, total, currency,
				  payment_intent, order_id, created_at, expires_at, completed_at FROM checkouts;
				DROP TABLE reservations;
				DROP TABLE checkouts;
				ALTER TABLE checkouts_old RENAME TO checkouts;
				INSERT INTO checkouts (id, status, lines, total, currency, payment_intent, order_id, created_at, expires_at)
					VALUES ('c1', 'completed', '[]', 100, 'EUR', 'pi_old', 'o1', '2026-12-18T10:00:00.000Z', '2026-12-18T10:35:00.000Z');
			`);
			made.close();
			const db = openDb(path);
			try {
				expect(db.prepare(`SELECT id, charged, taken, restocked_at FROM checkouts`).all()).toEqual([
					{ id: 'c1', charged: null, taken: null, restocked_at: null },
				]);
				expect(() => db.prepare(`UPDATE checkouts SET taken = 'not json' WHERE id = 'c1'`).run()).toThrow();
				const indexes = db
					.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'checkouts'`)
					.all();
				expect(indexes.map((i) => i.name)).toContain('checkouts_order');
			} finally {
				db.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('frees the stock of an expired session at once', async () => {
		const { checkout, product, deliver, orders, rows, statusOf, app } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 2 });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		const refused = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.9' },
			body: JSON.stringify({ items: [{ product: mug, quantity: 1 }] }),
		});
		expect(refused.status).toBe(409);
		const expired = eventOf('checkout.session.expired', sessionOf(co, { status: 'expired', payment_status: 'unpaid' }));
		expect((await deliver(expired)).status).toBe(200);
		expect(statusOf(co.id)).toBe('expired');
		expect(rows('SELECT * FROM reservations')).toEqual([]);
		expect(orders()).toHaveLength(0);
		// all of it may be bought again
		await checkout([{ product: mug, quantity: 2 }]);
	});

	it('leaves a completed checkout as it is when an expiry or a failure comes for it', async () => {
		const { checkout, product, deliver, orders, statusOf } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 2 });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		expect((await deliver(eventOf('checkout.session.expired', sessionOf(co)))).status).toBe(200);
		expect((await deliver(eventOf('checkout.session.async_payment_failed', sessionOf(co)))).status).toBe(200);
		expect(statusOf(co.id)).toBe('completed');
		expect(orders()).toHaveLength(1);
	});
});

describe('the copies of a product the stock is taken from', () => {
	it('keeps the product’s publishedAt and publish history, and tells webhooks of the live change', async () => {
		const { checkout, product, deliver, copies, rows, db, send, admin } = await start();
		const hook = await send(
			'POST',
			'/api/webhooks',
			{ name: 'sync', url: 'https://hooks.example/products', events: ['entry.publish'] },
			admin,
		);
		expect(hook.status, hook.text).toBe(201);
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const published = '2026-01-01T00:00:00.000Z';
		db.prepare('UPDATE entries SET published_at = ? WHERE id = ?').run(published, mug);
		const kinds = () =>
			rows('SELECT kind FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id', 'products', mug).map(
				(r) => r.kind,
			);
		const before = kinds();
		const co = await checkout([{ product: mug, quantity: 2 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		expect(copies(mug).live.stock).toBe(3);
		// a sale is not a publish: the product keeps its place in a list sorted by publishedAt
		expect(rows('SELECT published_at FROM entries WHERE id = ?', mug)[0].published_at).toBe(published);
		expect((await send('GET', `/api/products/${mug}`)).body.publishedAt).toBe(published);
		// and the history, which keeps 50 publishes and 100 in all, isn't filled by sales: a stock count is no edit
		expect(kinds()).toEqual(before);
		// the public copy did change, so a site built from it hears of it
		const payloads = rows(`SELECT payload FROM webhook_deliveries WHERE event = 'entry.publish'`).map((r) =>
			JSON.parse(r.payload),
		);
		expect(payloads.filter((p) => p.collection === 'products' && p.id === mug)).toHaveLength(2);
		// an editor's publish is as it was
		expect((await send('POST', `/api/products/${mug}/publish`, undefined, admin)).status).toBe(200);
		expect(rows('SELECT published_at FROM entries WHERE id = ?', mug)[0].published_at).not.toBe(published);
		expect(kinds().at(-1)).toBe('publish');
	});

	it('checks the live copy as a save is; a field a hook works out stays the draft’s until the next publish', async () => {
		const derived: Collection = {
			...products,
			fields: [...products.fields, { name: 'soldOut', type: 'boolean' }],
			hooks: {
				beforeChange: [{ name: 'soldOut', handler: ({ data }) => ({ ...data, soldOut: data.stock === 0 }) }],
			},
		};
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { checkout, product, deliver, orders, copies, db } = await start(
			configWith({ collections: [derived, ordersCollection({ currency: 'EUR' })] }),
		);
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 1 });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		expect(copies(mug).draft).toMatchObject({ stock: 0, soldOut: true });
		expect(copies(mug).live).toMatchObject({ stock: 0, soldOut: false });

		// a live copy that no longer passes the collection's checks is not written as it is
		const pen = await product({ title: 'Pen', price: eur(500), stock: 4 });
		const live = { ...copies(pen).live, title: 5 };
		db.prepare('UPDATE entries SET published = ? WHERE id = ?').run(JSON.stringify(live), pen);
		const second = await checkout([{ product: pen, quantity: 1 }]);
		expect((await deliver(paid(second))).status).toBe(200);
		expect(orders()[1].draft.note).toBe('Stock not taken: the products could not be saved (invalid)');
		expect(copies(pen).live).toEqual(live);
	});

	it('notes a variant that is gone when the payment comes, and cancelling puts none back for it', async () => {
		const { checkout, product, deliver, orders, copies, send, admin } = await start();
		const shirt = await product({
			title: 'Shirt',
			price: eur(2500),
			variants: [
				{ name: 'S', stock: 4 },
				{ name: 'L', stock: 5 },
			],
		});
		const co = await checkout([
			{ product: shirt, variant: 'L', quantity: 2 },
			{ product: shirt, variant: 'S', quantity: 1 },
		]);
		const before = copies(shirt);
		const large = before.draft.variants[1];
		// L is taken off the shop, and published, before the payment comes
		const withoutL = { ...before.draft, variants: [before.draft.variants[0]] };
		expect((await send('PATCH', `/api/products/${shirt}?publish=1`, withoutL, admin)).status).toBe(200);
		expect((await deliver(paid(co))).status).toBe(200);
		const [order] = orders();
		expect(order.draft.note).toBe('Stock not taken: Shirt (L): the variant is gone');
		expect(copies(shirt).live.variants.map((v: Doc) => v.stock)).toEqual([3]);
		// L comes back as it was, the same row
		const withL = { ...copies(shirt).draft, variants: [...copies(shirt).draft.variants, large] };
		expect((await send('PATCH', `/api/products/${shirt}?publish=1`, withL, admin)).status).toBe(200);
		expect(copies(shirt).live.variants[1].id).toBe(large.id);
		const cancelled = await send('POST', `/api/shop/orders/${order.id}/cancel`, {}, admin);
		expect(cancelled.status, cancelled.text).toBe(200);
		// S goes back; L, never taken, does not
		expect(copies(shirt).live.variants.map((v: Doc) => v.stock)).toEqual([4, 5]);
		expect(copies(shirt).draft.variants.map((v: Doc) => v.stock)).toEqual([4, 5]);
		expect(cancelled.body.notes).toContain('Stock not put back: Shirt (L): it was not taken when the order was paid');
	});
});

describe('charge.refunded', () => {
	it('raises refunded to what Stripe gave back, never lowers it and never above the total', async () => {
		const { checkout, product, deliver, orders, rows } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 2 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		const pi = `pi_${co.session}`;
		const refunded = () => orders()[0];

		expect((await deliver(refundOf(pi, 1000))).status).toBe(200);
		expect(refunded().draft).toMatchObject({ refunded: eur(1000), state: 'paid' });
		expect(refunded().live).toMatchObject({ refunded: eur(1000), state: 'paid' });
		// an older event that comes late
		expect((await deliver(refundOf(pi, 500))).status).toBe(200);
		expect(refunded().draft.refunded).toEqual(eur(1000));
		expect((await deliver(refundOf(pi, 3998, { refunded: true }))).status).toBe(200);
		expect(refunded().draft).toMatchObject({ refunded: eur(3998), state: 'refunded' });
		expect(refunded().live).toMatchObject({ refunded: eur(3998), state: 'refunded' });
		expect((await deliver(refundOf(pi, 99_999, { amount: 99_999, refunded: true }))).status).toBe(200);
		expect(refunded().draft.refunded).toEqual(eur(3998));
		const audits = rows(`SELECT details FROM audit_log WHERE action = 'shop.refund'`).map((r) => JSON.parse(r.details));
		expect(audits.map((a) => a.refunded)).toEqual([1000, 3998]);
	});

	it('never refunds above the order’s total, and finds the checkout by the charge’s metadata too', async () => {
		const { checkout, product, deliver, orders } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		const res = await deliver(
			refundOf('pi_unrelated', 50_000, { amount: 50_000, refunded: true, metadata: { checkout: co.id } }),
		);
		expect(res.status).toBe(200);
		// a payment intent that isn't this checkout's is not taken for it
		expect(orders()[0].draft.refunded).toEqual(eur(0));
		const ok = await deliver(refundOf(`pi_${co.session}`, 50_000, { amount: 50_000, refunded: true }));
		expect(ok.status).toBe(200);
		expect(orders()[0].draft).toMatchObject({ refunded: eur(1999), state: 'refunded' });
	});

	it('ignores a payment it doesn’t know, another currency and a refund of an order cancelled', async () => {
		const { checkout, product, deliver, orders, send, admin } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		const before = orders();
		expect((await deliver(refundOf('pi_nobody', 100))).status).toBe(200);
		expect((await deliver(refundOf(`pi_${co.session}`, 100, { currency: 'usd' }))).status).toBe(200);
		for (const amount of [-1, 1.5, '100', null])
			expect((await deliver(refundOf(`pi_${co.session}`, amount as number))).status).toBe(200);
		expect(orders()).toEqual(before);

		const [order] = orders();
		const cancelled = await send('PATCH', `/api/orders/${order.id}?publish=1`, { state: 'cancelled' }, admin);
		expect(cancelled.status, cancelled.text).toBe(200);
		expect((await deliver(refundOf(`pi_${co.session}`, 1999, { refunded: true }))).status).toBe(200);
		expect(orders()[0].draft).toMatchObject({ state: 'cancelled', refunded: eur(1999) });
	});

	it('asks Stripe to send a refund again while the order of its checkout is not made yet', async () => {
		let down = true;
		const hooked: Collection = {
			...ordersCollection({ currency: 'EUR' }),
			hooks: {
				afterChange: [
					{
						name: 'erp',
						onError: 'abort',
						handler: () => {
							if (down) throw new Error('the ERP is down');
						},
					},
				],
			},
		};
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { checkout, product, deliver, orders, clock } = await start(configWith({ collections: [products, hooked] }));
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		const pi = `pi_${co.session}`;
		expect((await deliver(paid(co))).status).toBe(500);
		// refunded in Stripe's dashboard while the order still fails: not lost, Stripe sends it again
		const refund = refundOf(pi, 1999, { amount: 1999, refunded: true, metadata: { checkout: co.id } });
		expect((await deliver(refund)).status).toBe(500);
		down = false;
		expect((await deliver(paid(co))).status).toBe(200);
		expect(orders()[0].draft.refunded).toEqual(eur(0));
		expect((await deliver(refund)).status).toBe(200);
		expect(orders()[0].draft).toMatchObject({ refunded: eur(1999), state: 'refunded' });

		// past Stripe's three days of trying, a checkout that never made an order is let go
		down = true;
		const stuck = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(stuck))).status).toBe(500);
		clock.now += 4 * DAY;
		const late = refundOf(`pi_${stuck.session}`, 1999, { metadata: { checkout: stuck.id } });
		expect((await deliver(late)).status).toBe(200);
	});
});

describe('what is not for the shop', () => {
	it('answers 200 to events it doesn’t handle and 400 to a body that isn’t an event', async () => {
		const { deliver, orders } = await start();
		for (const type of ['payment_intent.succeeded', 'customer.created', 'constructor', '__proto__', 'toString'])
			expect((await deliver(eventOf(type, { id: 'x' }))).status, type).toBe(200);
		for (const raw of ['{not json', '', 'null', '[]', '"text"', '{"type":1}', '{}'])
			expect((await deliver(raw)).status, raw).toBe(400);
		// a handled type with a body it can't use is ignored, not retried forever
		for (const object of [null, 'x', [], {}, { id: 5 }, { id: 'cs_test_unknown' }])
			expect((await deliver(eventOf('checkout.session.completed', object))).status).toBe(200);
		expect((await deliver(eventOf('charge.refunded', { payment_intent: { nested: true } }))).status).toBe(200);
		expect(orders()).toHaveLength(0);
	});

	it('takes `constructor` and `__proto__` keys as plain keys, polluting nothing', async () => {
		const { checkout, product, deliver, orders } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		const session = JSON.stringify(sessionOf(co))
			.replace(
				'"metadata":{',
				'"metadata":{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},',
			)
			.replace(
				'"customer_details":{',
				'"customer_details":{"__proto__":{"email":"evil@example.test","polluted":"yes"},"constructor":"x",',
			);
		const raw = `{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},"id":"evt_p","object":"event","livemode":false,"type":"checkout.session.completed","data":{"__proto__":{"object":{}},"object":${session}}}`;
		const res = await deliver(raw);
		expect(res.status, res.text).toBe(200);
		expect(({} as Doc).polluted).toBeUndefined();
		expect(Object.prototype).not.toHaveProperty('polluted');
		const [order] = orders();
		expect(order.draft.email).toBe('buyer@example.test');
		// keys that look like a prototype's in a refund
		const refund = `{"id":"evt_r","object":"event","livemode":false,"type":"charge.refunded","data":{"object":{"__proto__":{"payment_intent":"pi_${co.session}","amount_refunded":1999},"constructor":{},"currency":"eur"}}}`;
		expect((await deliver(refund)).status).toBe(200);
		expect(orders()[0].draft.refunded).toEqual(eur(0));
		expect(({} as Doc).polluted).toBeUndefined();
	});
});

describe('the emails', () => {
	it('sends the customer a confirmation and the owner a notice, with no way into the headers', async () => {
		const { checkout, product, deliver, orders, mails } = await start(withEmail());
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 3 });
		const co = await checkout([{ product: mug, quantity: 2 }], 'eve@example.test');
		const res = await deliver(
			paid(co, {
				amount_total: co.total + 500,
				total_details: { amount_discount: 0, amount_shipping: 500, amount_tax: 0 },
				customer_details: {
					email: 'evil@example.test\r\nBcc: victim@example.test',
					name: 'Eve\r\nBcc: victim@example.test\r\n\r\n<b>hi</b>',
					address: null,
				},
			}),
		);
		expect(res.status).toBe(200);
		await tick();
		// the address Stripe gave isn't one, so the checkout's is used
		expect(orders()[0].draft.email).toBe('eve@example.test');
		expect(mails.map((m) => m.to)).toEqual([['eve@example.test'], ['owner@shop.example']]);
		const [confirmation, notice] = mails;
		expect(confirmation.subject).toBe('Your order');
		expect(confirmation.text).toContain('2 × Mug: €39.98');
		expect(confirmation.text).toContain('Shipping: €5.00');
		expect(confirmation.text).toContain('Total: €44.98');
		// nothing the customer typed goes back out in the shop's mail
		expect(confirmation.text).not.toMatch(/Eve|victim|<b>/);
		expect(notice.subject).toBe('New order: €44.98');
		expect(notice.replyTo).toBe('eve@example.test');
		for (const m of mails) {
			const head = formatMessage({ ...m, from: 'shop@example.test' }).split('\r\n\r\n')[0];
			expect(head).not.toMatch(/bcc|victim/i);
			expect(m.subject).not.toMatch(/[\r\n]/);
			expect(m.text).not.toMatch(/\r|Eve\n/);
		}
		expect(notice.text).toContain('Eve Bcc: victim@example.test <b>hi</b>');
	});

	it('sends no confirmation when told not to, and a failing mail server loses no order', async () => {
		const { checkout, product, deliver, orders, mails } = await start(withEmail({ confirmation: false }), {
			sendEmail: () => {
				throw new Error('smtp down');
			},
		});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		await tick();
		expect(orders()).toHaveLength(1);
		expect(mails.map((m) => m.to)).toEqual([['owner@shop.example']]);
	});

	it('sends nothing without email in the config', async () => {
		const { checkout, product, deliver, mails } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999) });
		const co = await checkout([{ product: mug, quantity: 1 }]);
		expect((await deliver(paid(co))).status).toBe(200);
		await tick();
		expect(mails).toEqual([]);
	});
});
