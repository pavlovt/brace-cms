// After the payment: an admin refunds an order through Stripe or cancels it (its stock goes back), and a signed-in
// visitor lists their own orders. Stripe is a fake here; its webhook is the real route, so the races between the two
// are the real ones.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, ordersCollection, productFields, type Collection, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';
import { parseRefund, recordRefund, refundKey } from './shop-orders.ts';

const KEY = 'sk_test_zqxj-orders-test-key-1234567890';
const SECRET = 'whsec_zqxj-orders-signing-secret-1234567890';
const START = Date.parse('2026-12-18T10:00:00.000Z');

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
const base = {
	email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: {
		links: { verify: 'https://shop.example/verify?t={token}', reset: 'https://shop.example/reset?t={token}' },
	},
	confirmation: false,
};
const configWith = (over: Partial<Config> = {}, orders: Collection = ordersCollection({ currency: 'EUR' })) =>
	defineConfig({
		email: base.email,
		visitors: base.visitors,
		collections: [products, orders],
		shop: { ...shop, confirmation: false },
		...over,
	});

type Doc = Record<string, any>;
type StripeCall = { url: string; init: RequestInit; form: URLSearchParams };

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
	vi.restoreAllMocks();
});

const eur = (amount: number) => ({ amount, currency: 'EUR' });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const signatureOf = (body: string, t: number) => createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');

let events = 0;
const eventOf = (type: string, object: unknown) => ({
	id: `evt_test_${++events}`,
	object: 'event',
	created: Math.floor(START / 1000),
	livemode: false,
	type,
	data: { object },
});

/** What the fake Stripe answers a refund with, unless a test sets its own. */
const refundAnswer = (form: URLSearchParams, n: number, over: Record<string, unknown> = {}) =>
	Response.json({
		id: `re_test_${n}`,
		object: 'refund',
		amount: Number(form.get('amount')),
		currency: 'eur',
		payment_intent: form.get('payment_intent'),
		status: 'succeeded',
		...over,
	});

async function start(config: Config = configWith()) {
	const clock = { now: START };
	const calls: StripeCall[] = [];
	let sessions = 0;
	/** Set by a test: what happens while Stripe makes a refund, and what it answers. */
	const stripe: {
		during?: (call: StripeCall) => Promise<void>;
		answer?: (call: StripeCall, n: number) => Response | Promise<Response>;
	} = {};
	const stripeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.endsWith('/checkout/sessions')) {
			sessions++;
			return Response.json({ id: `cs_test_${sessions}`, url: `https://checkout.stripe.com/c/pay/cs_test_${sessions}` });
		}
		const call = { url, init: init ?? {}, form: new URLSearchParams(String(init?.body)) };
		calls.push(call);
		await stripe.during?.(call);
		return stripe.answer ? stripe.answer(call, calls.length) : refundAnswer(call.form, calls.length);
	}) as typeof fetch;
	const db = openDb(':memory:');
	const mails: Message[] = [];
	const app = await createApp({
		config,
		db,
		env: { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: SECRET },
		stripeFetch,
		webhookFetch: (async () => new Response('ok')) as typeof fetch,
		now: () => clock.now,
		sendEmail: async (_smtp, message) => void mails.push(message),
	});
	apps.push(app);
	const send = async (
		method: string,
		path: string,
		body?: unknown,
		token = '',
		headers: Record<string, string> = {},
	) => {
		const res = await app.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(token ? { authorization: `Bearer ${token}` } : {}),
				...headers,
			},
			body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
		});
		const text = await res.text();
		return { status: res.status, text, body: text ? JSON.parse(text) : null };
	};
	const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
		.token as string;
	const join = async (role: string) => {
		const invite = await send('POST', '/api/users/invites', { email: `${role}@example.com`, role }, admin);
		return (await send('POST', `/api/auth/invite/${invite.body.token}`, { password: 'long enough' })).body
			.token as string;
	};
	/** A verified visitor, signed in. */
	const visitor = async (email: string) => {
		await send('POST', '/api/visitors/signup', { email, password: 'visitor-pass-1', profile: {} });
		await tick();
		const token = decodeURIComponent(mails.at(-1)?.text.match(/t=([\w%-]+)/)?.[1] ?? '');
		await send('POST', '/api/visitors/verify/confirm', { token, password: 'visitor-pass-1' });
		const login = await send('POST', '/api/visitors/login', { email, password: 'visitor-pass-1' });
		const me = await send('GET', '/api/visitors/me', undefined, login.body.token);
		return { token: login.body.token as string, id: me.body.id as string };
	};
	const product = async (data: Record<string, unknown>) => {
		const res = await send('POST', '/api/products?publish=1', data, admin);
		expect(res.status, res.text).toBe(201);
		return res.body.id as string;
	};
	const rows = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Record<string, any>[];
	const deliver = async (event: unknown) => {
		const raw = JSON.stringify(event);
		const t = Math.floor(clock.now / 1000);
		const res = await app.request('/api/shop/stripe', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${signatureOf(raw, t)}` },
			body: raw,
		});
		expect(res.status, await res.text()).toBe(200);
	};
	let callers = 0;
	/** An order as a customer makes one: a checkout, then Stripe's signed word that it was paid. */
	const order = async (
		items: { product: string; quantity: number; variant?: string }[],
		token = '',
		between?: () => Promise<void>,
	) => {
		const res = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-forwarded-for': `10.2.0.${++callers}`,
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: JSON.stringify({ items }),
		});
		const made = (await res.json()) as { id: string };
		expect(res.status, JSON.stringify(made)).toBe(201);
		const [co] = rows('SELECT id, session, total FROM checkouts WHERE id = ?', made.id);
		await between?.();
		await deliver(
			eventOf('checkout.session.completed', {
				id: co.session,
				object: 'checkout.session',
				client_reference_id: co.id,
				payment_status: 'paid',
				currency: 'eur',
				amount_subtotal: co.total,
				amount_total: co.total,
				total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
				customer_details: { email: 'buyer@example.test', name: 'Ada Buyer', address: null },
				shipping_details: { name: 'Ada Buyer', address: { line1: '1 Secret Lane', city: 'Sofia', country: 'BG' } },
				payment_intent: `pi_${co.session}`,
				livemode: false,
			}),
		);
		const [row] = rows('SELECT order_id FROM checkouts WHERE id = ?', co.id);
		return { id: row.order_id as string, paymentIntent: `pi_${co.session}`, total: co.total as number };
	};
	/** Stripe's word that the payment has had `amount` refunded in all. */
	const refunded = (paymentIntent: string, amount: number) =>
		deliver(
			eventOf('charge.refunded', {
				id: `ch_${paymentIntent}`,
				object: 'charge',
				payment_intent: paymentIntent,
				amount_refunded: amount,
				currency: 'eur',
				livemode: false,
			}),
		);
	const copies = (collection: string, id: string) => {
		const [r] = rows('SELECT data, published, revision FROM entries WHERE collection = ? AND id = ?', collection, id);
		return { draft: JSON.parse(r.data) as Doc, live: JSON.parse(r.published) as Doc, revision: r.revision as number };
	};
	const audit = (action: string) =>
		rows('SELECT actor, actor_type, details FROM audit_log WHERE action = ? ORDER BY id', action).map((r) => ({
			actor: r.actor as string,
			type: r.actor_type as string,
			details: JSON.parse(r.details) as Doc,
		}));
	const refund = (id: string, body?: unknown, token = admin, headers: Record<string, string> = {}) =>
		send('POST', `/api/shop/orders/${id}/refund`, body, token, headers);
	const cancel = (id: string, body?: unknown, token = admin, headers: Record<string, string> = {}) =>
		send('POST', `/api/shop/orders/${id}/cancel`, body, token, headers);
	return {
		app,
		db,
		clock,
		calls,
		stripe,
		send,
		admin,
		join,
		visitor,
		product,
		order,
		refunded,
		copies,
		audit,
		refund,
		cancel,
		rows,
		deliver,
	};
}

describe('the helpers', () => {
	it('derive one Idempotency-Key from the order, the amount refunded before and the amount', () => {
		expect(refundKey('o1', 0, 500)).toBe(refundKey('o1', 0, 500));
		expect(refundKey('o1', 0, 500)).toMatch(/^brace-cms-refund-[0-9a-f]{64}$/);
		const others = [refundKey('o1', 500, 500), refundKey('o1', 0, 501), refundKey('o2', 0, 500)];
		expect(new Set([refundKey('o1', 0, 500), ...others]).size).toBe(4);
		// the parts can't run together into the same text
		expect(refundKey('o1', 15, 0)).not.toBe(refundKey('o11', 5, 0));
	});

	it('record a refund only upwards, within the total, and from the amount refunded before', () => {
		const doc = (refunded: number, state = 'paid') => ({ state, total: eur(1000), refunded: eur(refunded) });
		const a = doc(0);
		expect(recordRefund(a, 0, 300, 'EUR')).toBe(true);
		expect(a).toMatchObject({ refunded: eur(300), state: 'paid' });
		// the webhook recorded it first: nothing is added twice
		const b = doc(300);
		expect(recordRefund(b, 0, 300, 'EUR')).toBe(false);
		expect(b.refunded).toEqual(eur(300));
		// Stripe's dashboard refunded more meanwhile: never lowered
		const c = doc(800);
		expect(recordRefund(c, 0, 300, 'EUR')).toBe(false);
		expect(c.refunded).toEqual(eur(800));
		// all of it, capped at the total
		const d = doc(400, 'fulfilled');
		expect(recordRefund(d, 400, 900, 'EUR')).toBe(true);
		expect(d).toMatchObject({ refunded: eur(1000), state: 'refunded' });
		const e = doc(0, 'cancelled');
		recordRefund(e, 0, 1000, 'EUR');
		expect(e).toMatchObject({ refunded: eur(1000), state: 'cancelled' });
		// another currency is not this order's money
		const f = doc(0);
		expect(recordRefund(f, 0, 300, 'USD')).toBe(false);
		expect(f.refunded).toEqual(eur(0));
	});

	it('read a refund body, with constructor and __proto__ as unknown fields', () => {
		expect(parseRefund({})).toEqual({ amount: null });
		expect(parseRefund({ amount: 250 })).toEqual({ amount: 250 });
		for (const amount of [0, -1, 1.5, '100', Number.MAX_SAFE_INTEGER + 2, true])
			expect(parseRefund({ amount }), String(amount)).toHaveProperty('issues.amount');
		const parsed = parseRefund(JSON.parse('{"constructor": 1, "__proto__": {"amount": 5}, "amount": 3}'));
		expect('issues' in parsed && Object.keys(parsed.issues).sort()).toEqual(['__proto__', 'constructor']);
		expect(parseRefund([])).toHaveProperty('issues');
		expect(parseRefund(null)).toHaveProperty('issues');
	});
});

describe('POST /api/shop/orders/:id/refund', () => {
	it('refunds the rest through Stripe, records it on both copies, notes it and audits it', async () => {
		const { product, order, refund, calls, copies, audit } = await start();
		const mug = await product({ title: 'Mug', price: eur(1999), stock: 5 });
		const made = await order([{ product: mug, quantity: 2 }]);
		const res = await refund(made.id);
		expect(res.status, res.text).toBe(200);
		expect(res.body).toMatchObject({
			id: made.id,
			refund: { id: 're_test_1', status: 'succeeded', amount: 3998, currency: 'EUR' },
			state: 'refunded',
			refunded: eur(3998),
			recorded: true,
		});
		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call.url).toBe('https://api.stripe.com/v1/refunds');
		expect(call.init.method).toBe('POST');
		expect(call.init.redirect).toBe('error');
		expect(call.init.signal).toBeInstanceOf(AbortSignal);
		const headers = call.init.headers as Record<string, string>;
		expect(headers.authorization).toBe(`Bearer ${KEY}`);
		expect(headers['content-type']).toBe('application/x-www-form-urlencoded');
		expect(headers['idempotency-key']).toBe(refundKey(made.id, 0, 3998));
		expect(Object.fromEntries(call.form)).toEqual({
			payment_intent: made.paymentIntent,
			amount: '3998',
			'metadata[order]': made.id,
		});
		const { draft, live, revision } = copies('orders', made.id);
		for (const doc of [draft, live]) {
			expect(doc).toMatchObject({ state: 'refunded', refunded: eur(3998) });
			expect(doc.note).toMatch(/refunded €39\.98 by admin@example\.com \(Stripe re_test_1, succeeded\)$/);
			expect(doc.note).not.toContain(KEY);
		}
		expect(res.body.revision).toBe(revision);
		expect(audit('shop.refund')).toEqual([
			{
				actor: 'admin@example.com',
				type: 'user',
				details: {
					order: made.id,
					amount: 3998,
					currency: 'EUR',
					refund: 're_test_1',
					status: 'succeeded',
					recorded: true,
				},
			},
		]);
		// all of it is back: nothing more to refund, and Stripe isn't asked
		expect((await refund(made.id)).body).toEqual({ error: 'state', state: 'refunded' });
		expect(calls).toHaveLength(1);
	});

	it('refunds a part, then the rest, each with its own key, and refuses more than is left', async () => {
		const { product, order, refund, calls, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 3 }]);
		const tooMuch = await refund(made.id, { amount: 3001 });
		expect(tooMuch).toMatchObject({ status: 422, body: { error: 'amount_too_large', remaining: 3000 } });
		expect(calls).toHaveLength(0);

		expect((await refund(made.id, { amount: 1000 })).body).toMatchObject({ state: 'paid', refunded: eur(1000) });
		expect((await refund(made.id, { amount: 2001 })).body).toMatchObject({
			error: 'amount_too_large',
			remaining: 2000,
		});
		const rest = await refund(made.id);
		expect(rest.body).toMatchObject({ state: 'refunded', refunded: eur(3000), refund: { amount: 2000 } });
		expect(calls.map((c) => (c.init.headers as Record<string, string>)['idempotency-key'])).toEqual([
			refundKey(made.id, 0, 1000),
			refundKey(made.id, 1000, 2000),
		]);
		expect(copies('orders', made.id).live.note.match(/refunded €/g)).toHaveLength(2);
	});

	it('is for admins alone: not anonymous callers, visitors, keys, editors or a role the orders let in', async () => {
		const clerkOrders = ordersCollection({
			currency: 'EUR',
			access: { read: () => true, create: () => true, update: () => true, delete: () => true, publish: () => true },
		});
		const config = configWith(
			{
				roles: {
					clerk: { label: 'Clerk', collections: { orders: ['read', 'update'], products: ['read'] } },
				},
			},
			clerkOrders,
		);
		const { product, order, refund, cancel, join, visitor, send, admin, calls, copies } = await start(config);
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 1 }]);
		const editor = await join('editor');
		const clerk = await join('clerk');
		const key = (await send('POST', '/api/keys', { name: 'all', access: 'write' }, admin)).body.key as string;
		const { token: visitorToken } = await visitor('vera@example.test');
		// the clerk may change the order as an entry, but money and stock are an admin's
		expect((await send('PATCH', `/api/orders/${made.id}`, { name: 'Ada' }, clerk)).status).toBe(200);
		for (const [who, token, status] of [
			['anonymous', '', 401],
			['visitor', visitorToken, 403],
			['key', key, 403],
			['editor', editor, 403],
			['clerk', clerk, 403],
		] as const) {
			expect((await refund(made.id, {}, token)).status, who).toBe(status);
			expect((await cancel(made.id, {}, token)).status, who).toBe(status);
			// an order that doesn't exist answers the same, so nobody learns which ones do
			expect((await refund('nope', {}, token)).status, who).toBe(status);
		}
		expect(calls).toHaveLength(0);
		expect(copies('orders', made.id).live).toMatchObject({ state: 'paid', refunded: eur(0) });
		expect((await refund('nope', {})).status).toBe(404);
	});

	it("follows the orders collection's own update rule, which can narrow even an admin", async () => {
		const locked = ordersCollection({
			currency: 'EUR',
			access: {
				read: ({ user }) => user?.role === 'admin',
				create: ({ user }) => user?.role === 'admin',
				update: ({ user, doc }) => user?.role === 'admin' && doc?.name !== 'Locked',
				delete: () => false,
				publish: ({ user }) => user?.role === 'admin',
			},
		});
		const { product, order, refund, cancel, send, admin, calls } = await start(configWith({}, locked));
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 1 }]);
		expect((await send('PATCH', `/api/orders/${made.id}`, { name: 'Locked' }, admin)).status).toBe(200);
		expect((await refund(made.id)).status).toBe(403);
		expect((await cancel(made.id)).status).toBe(403);
		expect(calls).toHaveLength(0);
	});

	it('refuses what has no payment, a stale If-Match, and a body it does not take, before asking Stripe', async () => {
		const { product, order, refund, send, admin, calls, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 1 }]);
		const { revision } = copies('orders', made.id);
		expect((await refund(made.id, {}, admin, { 'if-match': `"${revision - 1}"` })).body).toEqual({
			error: 'stale',
			revision,
		});
		const bad = await refund(made.id, JSON.parse('{"amount": 5, "constructor": 1, "__proto__": {"x": 1}}'));
		expect(bad).toMatchObject({ status: 400, body: { error: 'invalid' } });
		expect(Object.keys(bad.body.issues).sort()).toEqual(['__proto__', 'constructor']);
		for (const amount of [0, -5, 2.5, '500'])
			expect((await refund(made.id, { amount })).status, String(amount)).toBe(400);
		expect(
			(await refund(made.id, 'amount=5', admin, { 'content-type': 'application/x-www-form-urlencoded' })).status,
		).toBe(415);
		expect((await refund(made.id, '{"amount":', admin)).status).toBe(400);
		expect((await refund(made.id, { amount: 1, pad: 'x'.repeat(2000) })).status).toBe(413);

		const manual = await send(
			'POST',
			'/api/orders?publish=1',
			{
				state: 'paid',
				checkout: 'cs_manual',
				email: 'buyer@example.test',
				lines: [],
				total: eur(500),
				refunded: eur(0),
			},
			admin,
		);
		expect((await refund(manual.body.id)).body).toEqual({ error: 'no_payment' });
		expect(calls).toHaveLength(0);
		// the If-Match the admin page sends, of the revision it shows
		expect((await refund(made.id, {}, admin, { 'if-match': `"${revision}"` })).status).toBe(200);
	});

	it("answers Stripe's errors with a 502 that holds neither Stripe's words nor the key", async () => {
		const { product, order, refund, stripe, copies, audit } = await start();
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 1 }]);
		const said = `Charge already refunded, with key ${KEY} and sk_live_somethingElse1234`;
		const cases: [() => Response | Promise<Response>, number, Record<string, unknown>][] = [
			[
				() =>
					Response.json(
						{ error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: said } },
						{ status: 400 },
					),
				502,
				{ error: 'payment_provider_error', code: 'charge_already_refunded' },
			],
			[() => new Response('<html>bad gateway</html>', { status: 502 }), 502, { error: 'payment_provider_error' }],
			[
				() => {
					throw new TypeError(`fetch failed for ${KEY}`);
				},
				502,
				{ error: 'payment_provider_error' },
			],
			[() => Response.json({ id: 'not-a-refund', status: 'succeeded' }), 502, { error: 'payment_provider_error' }],
			[
				() => Response.json({ id: 're_x1', amount: 1000, currency: 'usd', status: 'succeeded' }),
				502,
				{ error: 'payment_provider_error' },
			],
			[
				() => Response.json({ id: 're_x2', amount: 1000, currency: 'eur', status: 'failed' }),
				502,
				{ error: 'refund_failed', refund: 're_x2' },
			],
			[
				() => Response.json({ id: 're_x3', amount: 1000, currency: 'eur', status: 'canceled' }),
				409,
				{ error: 'refund_canceled', refund: 're_x3' },
			],
			[
				() => Response.json({ id: 're_x4', amount: 1000, currency: 'eur', status: 'requires_action' }),
				502,
				{ error: 'refund_not_finished', refund: 're_x4', state: 'requires_action' },
			],
		];
		for (const [answer, status, body] of cases) {
			stripe.answer = answer;
			const res = await refund(made.id);
			expect(res.status, res.text).toBe(status);
			expect(res.body).toEqual(body);
			expect(res.text).not.toContain(KEY);
			expect(res.text).not.toContain('already refunded,');
		}
		const logged = errors.mock.calls.map((args) => args.join(' ')).join('\n');
		expect(logged).toContain('charge_already_refunded');
		expect(logged).not.toContain(KEY);
		expect(logged).not.toContain('sk_live_somethingElse1234');
		expect(copies('orders', made.id).live).toMatchObject({ state: 'paid', refunded: eur(0) });
		expect(copies('orders', made.id).live.note ?? '').not.toContain('refunded');
		expect(audit('shop.refund')).toEqual([]);
		expect(audit('shop.refund_failed')).toHaveLength(cases.length);
		expect(audit('shop.refund_failed')[0]).toMatchObject({
			actor: 'admin@example.com',
			details: { order: made.id, amount: 1000, error: 'payment_provider_error' },
		});
	});

	it('makes one refund of a double click, and the same one again when it is retried', async () => {
		const { product, order, refund, stripe, calls, copies } = await start();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 2 }]);
		let release = () => {};
		stripe.during = () => new Promise<void>((resolve) => (release = resolve));
		const first = refund(made.id, { amount: 500 });
		await tick();
		const second = await refund(made.id, { amount: 500 });
		expect(second).toMatchObject({ status: 409, body: { error: 'busy' } });
		release();
		expect((await first).status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(copies('orders', made.id).live.refunded).toEqual(eur(500));

		// Stripe made it, but the answer was lost: the retry has the same key, so Stripe answers with the same refund
		stripe.during = undefined;
		stripe.answer = () => {
			throw new TypeError('socket hang up');
		};
		expect((await refund(made.id, { amount: 500 })).status).toBe(502);
		stripe.answer = undefined;
		expect((await refund(made.id, { amount: 500 })).status).toBe(200);
		const keys = calls.map((c) => (c.init.headers as Record<string, string>)['idempotency-key']);
		expect(keys).toEqual([refundKey(made.id, 0, 500), refundKey(made.id, 500, 500), refundKey(made.id, 500, 500)]);
		expect(copies('orders', made.id).live.refunded).toEqual(eur(1000));
	});

	it("refunds only the payment of the order's own checkout, and never more than it charged", async () => {
		const { product, order, refund, send, admin, calls } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const first = await order([{ product: mug, quantity: 1 }]);
		const second = await order([{ product: mug, quantity: 2 }]);
		// whoever may change orders points one at another payment on the same Stripe account
		const pointed = await send(
			'PATCH',
			`/api/orders/${second.id}?publish=1`,
			{ paymentIntent: first.paymentIntent },
			admin,
		);
		expect(pointed.status, pointed.text).toBe(200);
		expect(await refund(second.id)).toMatchObject({ status: 409, body: { error: 'no_payment' } });
		expect(calls).toHaveLength(0);
		// or raises the total: what can be refunded is what the checkout charged
		expect((await send('PATCH', `/api/orders/${first.id}?publish=1`, { total: eur(900_000) }, admin)).status).toBe(200);
		expect((await refund(first.id, { amount: 1001 })).body).toEqual({ error: 'amount_too_large', remaining: 1000 });
		const res = await refund(first.id);
		expect(res.status, res.text).toBe(200);
		expect(calls.map((c) => Object.fromEntries(c.form))).toEqual([
			{ payment_intent: first.paymentIntent, amount: '1000', 'metadata[order]': first.id },
		]);
		// an order made by hand has no checkout, so no payment to refund, whatever it names
		const manual = await send(
			'POST',
			'/api/orders?publish=1',
			{
				state: 'paid',
				checkout: 'cs_by_hand',
				paymentIntent: second.paymentIntent,
				email: 'buyer@example.test',
				lines: [],
				total: eur(2000),
				refunded: eur(0),
			},
			admin,
		);
		expect(manual.status, manual.text).toBe(201);
		expect((await refund(manual.body.id)).body).toEqual({ error: 'no_payment' });
		expect(calls).toHaveLength(1);
	});

	it('records a pending refund only once Stripe has made it', async () => {
		const { product, order, refund, refunded, stripe, copies, audit } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 1 }]);
		stripe.answer = (call, n) => refundAnswer(call.form, n, { status: 'pending' });
		const res = await refund(made.id, { amount: 400 });
		expect(res.status, res.text).toBe(202);
		expect(res.body).toMatchObject({
			id: made.id,
			refund: { id: 're_test_1', status: 'pending', amount: 400, currency: 'EUR' },
			state: 'paid',
			refunded: eur(0),
			recorded: false,
		});
		const { draft, live } = copies('orders', made.id);
		for (const doc of [draft, live]) {
			expect(doc.refunded).toEqual(eur(0));
			expect(doc.note).toMatch(/refund of €4\.00 asked by admin@example\.com \(Stripe re_test_1, pending\)/);
		}
		expect(audit('shop.refund').at(-1)?.details).toMatchObject({ status: 'pending', recorded: false });
		// Stripe's webhook records it once it is made
		await refunded(made.paymentIntent, 400);
		expect(copies('orders', made.id).live.refunded).toEqual(eur(400));
	});
});

describe('a refund and the webhook at the same time', () => {
	it('counts a refund once when the webhook records it first', async () => {
		const { product, order, refund, refunded, stripe, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 3 }]);
		// Stripe sends charge.refunded before it answers the request
		stripe.during = () => refunded(made.paymentIntent, 1000);
		const res = await refund(made.id, { amount: 1000 });
		expect(res.body).toMatchObject({ state: 'paid', refunded: eur(1000), recorded: true });
		for (const doc of Object.values(copies('orders', made.id)).slice(0, 2) as Doc[])
			expect(doc.refunded).toEqual(eur(1000));
	});

	it('counts a refund once when the webhook comes after it', async () => {
		const { product, order, refund, refunded, copies, audit } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 3 }]);
		expect((await refund(made.id, { amount: 1000 })).body.refunded).toEqual(eur(1000));
		const { revision } = copies('orders', made.id);
		await refunded(made.paymentIntent, 1000);
		expect(copies('orders', made.id)).toMatchObject({ revision, live: { refunded: eur(1000) } });
		expect(audit('shop.stripe_event').at(-1)?.details).toMatchObject({ outcome: 'no_change' });
	});

	it('keeps what Stripe says when more was refunded in its dashboard meanwhile', async () => {
		const { product, order, refund, refunded, stripe, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 3 }]);
		stripe.during = () => refunded(made.paymentIntent, 1500);
		expect((await refund(made.id, { amount: 1000 })).body.refunded).toEqual(eur(1500));
		// and the rest is what is left after both
		stripe.during = undefined;
		expect((await refund(made.id, { amount: 1501 })).body).toMatchObject({
			error: 'amount_too_large',
			remaining: 1500,
		});
		expect(copies('orders', made.id).live).toMatchObject({ state: 'paid', refunded: eur(1500) });
	});

	it('writes again from the order as it is now when the webhook changed it while the hooks ran', async () => {
		let race: (() => Promise<void>) | undefined;
		const raced = {
			...ordersCollection({ currency: 'EUR' }),
			hooks: {
				// the admin's write waits here; Stripe's webhook raises `refunded` meanwhile
				beforeChange: [
					async ({ user }: { user: unknown }) => {
						if (!user || !race) return;
						const run = race;
						race = undefined;
						await run();
					},
				],
			},
		} as Collection;
		const { product, order, refund, refunded, copies } = await start(configWith({}, raced));
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 3 }]);
		race = () => refunded(made.paymentIntent, 3000);
		const res = await refund(made.id, { amount: 3000 });
		expect(res.body).toMatchObject({ state: 'refunded', refunded: eur(3000), recorded: true });
		const { draft, live } = copies('orders', made.id);
		for (const doc of [draft, live]) {
			expect(doc).toMatchObject({ state: 'refunded', refunded: eur(3000) });
			expect(doc.note.match(/refunded €30\.00/g)).toHaveLength(1);
		}
	});

	it('refunds a cancelled order, which stays cancelled', async () => {
		const { product, order, refund, cancel, refunded, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 1 }]);
		expect((await cancel(made.id)).status).toBe(200);
		expect((await refund(made.id)).body).toMatchObject({ state: 'cancelled', refunded: eur(1000) });
		await refunded(made.paymentIntent, 1000);
		expect(copies('orders', made.id).live).toMatchObject({ state: 'cancelled', refunded: eur(1000) });
	});
});

describe('POST /api/shop/orders/:id/cancel', () => {
	it('cancels a paid order and puts the stock back in both copies, by the variant sold', async () => {
		const { product, order, cancel, send, admin, copies, audit, calls } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const shirt = await product({
			title: 'Shirt',
			price: eur(2000),
			variants: [
				{ name: 'S', stock: 3 },
				{ name: 'M', stock: 2 },
			],
		});
		// a draft with its own stock, not published yet: both copies are given back what each lost
		expect((await send('PATCH', `/api/products/${mug}`, { stock: 7 }, admin)).status).toBe(200);
		const made = await order([
			{ product: mug, quantity: 2 },
			{ product: shirt, quantity: 1, variant: 'M' },
		]);
		expect(copies('products', mug)).toMatchObject({ live: { stock: 3 }, draft: { stock: 5 } });
		// the variant is renamed after the sale: its row is still the one the stock goes back to
		const renamed = copies('products', shirt).live.variants.map((v: Doc) =>
			v.name === 'M' ? { ...v, name: 'Medium' } : v,
		);
		expect((await send('PATCH', `/api/products/${shirt}?publish=1`, { variants: renamed }, admin)).status).toBe(200);

		const res = await cancel(made.id);
		expect(res.status, res.text).toBe(200);
		expect(res.body).toMatchObject({
			id: made.id,
			state: 'cancelled',
			restocked: [
				{ product: mug, title: 'Mug', quantity: 2 },
				{ product: shirt, title: 'Shirt', variant: 'M', quantity: 1 },
			],
			notes: [],
			refunded: false,
			refundable: eur(4000),
		});
		expect(copies('products', mug)).toMatchObject({ live: { stock: 5 }, draft: { stock: 7 } });
		const medium = (doc: Doc) => doc.variants.find((v: Doc) => v.name === 'Medium').stock;
		expect(medium(copies('products', shirt).live)).toBe(2);
		expect(medium(copies('products', shirt).draft)).toBe(2);
		const { draft, live } = copies('orders', made.id);
		for (const doc of [draft, live]) {
			expect(doc.state).toBe('cancelled');
			expect(doc.note).toMatch(/cancelled by admin@example\.com; 3 put back in stock; no money refunded$/);
		}
		expect(calls).toHaveLength(0);
		expect(audit('shop.cancel')).toEqual([
			{
				actor: 'admin@example.com',
				type: 'user',
				details: { order: made.id, restocked: 2, quantity: 3, notes: 0 },
			},
		]);
		// once only
		expect((await cancel(made.id)).body).toEqual({ error: 'state', state: 'cancelled' });
		expect(copies('products', mug).live.stock).toBe(5);
	});

	it('cancels only a paid order: not a fulfilled, refunded or cancelled one', async () => {
		const { product, order, cancel, refund, send, admin, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const shipped = await order([{ product: mug, quantity: 1 }]);
		expect((await send('PATCH', `/api/orders/${shipped.id}?publish=1`, { state: 'fulfilled' }, admin)).status).toBe(
			200,
		);
		expect((await cancel(shipped.id)).body).toEqual({ error: 'state', state: 'fulfilled' });
		// fulfilled in the draft only: the order is not cancelled from under the change
		const drafted = await order([{ product: mug, quantity: 1 }]);
		expect((await send('PATCH', `/api/orders/${drafted.id}`, { state: 'fulfilled' }, admin)).status).toBe(200);
		expect((await cancel(drafted.id)).status).toBe(409);
		const back = await order([{ product: mug, quantity: 1 }]);
		expect((await refund(back.id)).status).toBe(200);
		expect((await cancel(back.id)).body).toEqual({ error: 'state', state: 'refunded' });
		// a part refund doesn't stop it: the rest can be refunded afterwards
		const part = await order([{ product: mug, quantity: 2 }]);
		expect((await refund(part.id, { amount: 500 })).status).toBe(200);
		expect((await cancel(part.id)).body).toMatchObject({ state: 'cancelled', refundable: eur(1500) });
		expect(copies('products', mug).live.stock).toBe(9 - 1 - 1 - 1);
		expect((await cancel(part.id, { restock: false })).status).toBe(400);
		const proto = await cancel(back.id, JSON.parse('{"__proto__": {"x": 1}, "constructor": 1}'));
		expect(proto.status).toBe(400);
		expect(Object.keys(proto.body.issues).sort()).toEqual(['__proto__', 'constructor']);
	});

	it('never puts back stock that is not counted, was not taken, or belongs to a deleted product', async () => {
		const { product, order, cancel, send, admin, copies } = await start();
		const free = await product({ title: 'Ebook', price: eur(500) });
		const gone = await product({ title: 'Poster', price: eur(800), stock: 4 });
		const last = await product({ title: 'Print', price: eur(900), stock: 3 });
		const twice = await product({
			title: 'Cap',
			price: eur(700),
			variants: [
				{ name: 'Red', stock: 5 },
				{ name: 'Blue', stock: 5 },
			],
		});
		const made = await order(
			[
				{ product: free, quantity: 1 },
				{ product: gone, quantity: 1 },
				{ product: last, quantity: 3 },
				{ product: twice, quantity: 1, variant: 'Red' },
			],
			'',
			// sold elsewhere by hand while the customer paid: the webhook found 1 of the 3, and noted 2 short
			async () => {
				expect((await send('PATCH', `/api/products/${last}?publish=1`, { stock: 1 }, admin)).status).toBe(200);
			},
		);
		expect(copies('products', last).live.stock).toBe(0);
		expect(copies('orders', made.id).live.note).toContain('Oversold: Print short by 2');
		expect((await send('DELETE', `/api/products/${gone}`, undefined, admin)).status).toBe(204);
		// the Red row is gone, and a new one has its name
		const caps = copies('products', twice).live.variants.filter((v: Doc) => v.name !== 'Red');
		const red = { name: 'Red', stock: 1 };
		expect((await send('PATCH', `/api/products/${twice}?publish=1`, { variants: [...caps, red] }, admin)).status).toBe(
			200,
		);

		const res = await cancel(made.id);
		expect(res.status, res.text).toBe(200);
		// only the one the webhook took
		expect(res.body.restocked).toEqual([{ product: last, title: 'Print', quantity: 1 }]);
		expect(res.body.notes).toEqual([
			'Stock not put back: Poster has been deleted',
			'Stock not put back: Cap (Red): the variant is gone, or its name is not unique',
		]);
		expect(copies('products', last).live.stock).toBe(1);
		expect(copies('products', free).live).not.toHaveProperty('stock');
		expect(copies('products', twice).live.variants.find((v: Doc) => v.name === 'Red').stock).toBe(1);
		expect(copies('orders', made.id).live.note).toContain('Stock not put back: Poster has been deleted');
	});

	it('puts nothing back when the webhook could not take the stock at all', async () => {
		let refuse = false;
		const guarded = {
			...products,
			hooks: {
				beforeChange: [
					({ cancel }: { cancel: (reason: string) => never }) => {
						if (refuse) cancel('Stock is managed elsewhere');
					},
				],
			},
		} as Collection;
		const { product, order, cancel, copies } = await start(
			configWith({ collections: [guarded, ordersCollection({ currency: 'EUR' })] }),
		);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		refuse = true;
		const made = await order([{ product: mug, quantity: 2 }]);
		refuse = false;
		expect(copies('orders', made.id).live.note).toContain('Stock not taken: the products could not be saved');
		const res = await cancel(made.id);
		expect(res.body).toMatchObject({
			state: 'cancelled',
			restocked: [],
			notes: ['Stock not put back: it was not taken when the order was paid'],
		});
		expect(copies('products', mug).live.stock).toBe(5);
	});

	it('puts back no stock for an order made by hand, which has no record of the stock it took', async () => {
		const { product, cancel, send, admin, copies } = await start();
		const shirt = await product({
			title: 'Shirt',
			price: eur(2000),
			variants: [
				{ name: 'S', stock: 3 },
				{ name: 'M', stock: 2 },
			],
		});
		const manual = await send(
			'POST',
			'/api/orders?publish=1',
			{
				state: 'paid',
				checkout: 'cs_by_hand',
				email: 'buyer@example.test',
				lines: [{ product: shirt, title: 'Shirt', variant: 'S', quantity: 2, unit: eur(2000), total: eur(4000) }],
				total: eur(4000),
				refunded: eur(0),
			},
			admin,
		);
		const res = await cancel(manual.body.id);
		expect(res.status, res.text).toBe(200);
		expect(res.body).toMatchObject({
			state: 'cancelled',
			restocked: [],
			notes: [
				'Stock not put back: there is no record of the stock this order took (it was made by hand, imported, or paid before 0.40)',
			],
		});
		expect(copies('products', shirt).live.variants.find((v: Doc) => v.name === 'S').stock).toBe(3);
		expect(copies('orders', manual.body.id).live.note).toContain('there is no record of the stock this order took');
	});

	it('puts back only what the webhook took, by its own record, with no note field to read', async () => {
		const plain = ordersCollection({ currency: 'EUR' });
		const noNote = { ...plain, fields: plain.fields.filter((f) => f.name !== 'note') };
		const { product, order, cancel, send, admin, copies } = await start(configWith({}, noNote));
		const print = await product({ title: 'Print', price: eur(900), stock: 3 });
		const ebook = await product({ title: 'Ebook', price: eur(500) });
		const made = await order(
			[
				{ product: print, quantity: 3 },
				{ product: ebook, quantity: 2 },
			],
			'',
			// sold elsewhere by hand while the customer paid: the webhook found 1 of the 3
			async () => {
				expect((await send('PATCH', `/api/products/${print}?publish=1`, { stock: 1 }, admin)).status).toBe(200);
			},
		);
		expect(copies('products', print)).toMatchObject({ live: { stock: 0 }, draft: { stock: 0 } });
		// counted from now on, after the sale, which took none of it
		expect((await send('PATCH', `/api/products/${ebook}?publish=1`, { stock: 10 }, admin)).status).toBe(200);
		const res = await cancel(made.id);
		expect(res.status, res.text).toBe(200);
		expect(res.body.restocked).toEqual([{ product: print, title: 'Print', quantity: 1 }]);
		expect(copies('products', print)).toMatchObject({ live: { stock: 1 }, draft: { stock: 1 } });
		expect(copies('products', ebook)).toMatchObject({ live: { stock: 10 }, draft: { stock: 10 } });
	});

	it('is not misled by an edited note, or by two products of one title', async () => {
		const { product, order, cancel, send, admin, copies } = await start();
		const gone = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const other = await product({ title: 'Mug', price: eur(1200), stock: 5 });
		const print = await product({ title: 'Print', price: eur(900), stock: 3 });
		const made = await order(
			[
				{ product: gone, quantity: 1 },
				{ product: other, quantity: 2 },
				{ product: print, quantity: 3 },
			],
			'',
			async () => {
				expect((await send('DELETE', `/api/products/${gone}`, undefined, admin)).status).toBe(204);
				expect((await send('PATCH', `/api/products/${print}?publish=1`, { stock: 1 }, admin)).status).toBe(200);
			},
		);
		expect(copies('orders', made.id).live.note).toContain('Stock not taken: Mug has been deleted');
		expect(copies('products', other).live.stock).toBe(3);
		// the note is the owner's to write: what it says puts nothing back, and leaves nothing out
		const edited = await send('PATCH', `/api/orders/${made.id}?publish=1`, { note: 'Checked by hand' }, admin);
		expect(edited.status, edited.text).toBe(200);
		const res = await cancel(made.id);
		expect(res.body.restocked).toEqual([
			{ product: other, title: 'Mug', quantity: 2 },
			{ product: print, title: 'Print', quantity: 1 },
		]);
		expect(res.body.notes).toEqual(['Stock not put back: Mug: it was not taken when the order was paid']);
		expect(copies('products', other).live.stock).toBe(5);
		expect(copies('products', print).live.stock).toBe(1);
	});

	it('puts the stock back once: the order then stays cancelled, and is not cancelled again', async () => {
		const { product, order, cancel, send, admin, copies, db } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 2 }]);
		expect(copies('products', mug).live.stock).toBe(3);
		expect((await cancel(made.id)).status).toBe(200);
		expect(copies('products', mug).live.stock).toBe(5);
		// set back to paid, published or in the draft: refused, as the stock it took is back on sale
		for (const path of [`/api/orders/${made.id}?publish=1`, `/api/orders/${made.id}`]) {
			const res = await send('PATCH', path, { state: 'paid' }, admin);
			expect(res.status, path).toBe(409);
			expect(res.body).toMatchObject({ error: 'restocked', collection: 'orders', id: made.id });
		}
		expect((await send('PATCH', `/api/orders/${made.id}?publish=1`, { state: 'fulfilled' }, admin)).status).toBe(409);
		expect(copies('orders', made.id)).toMatchObject({ draft: { state: 'cancelled' }, live: { state: 'cancelled' } });
		// anything else about it can still be changed
		expect((await send('PATCH', `/api/orders/${made.id}?publish=1`, { name: 'Ada' }, admin)).status).toBe(200);
		// and should its state come back some other way, a second cancel puts nothing back
		db.prepare(
			`UPDATE entries SET data = json_set(data, '$.state', 'paid'), published = json_set(published, '$.state', 'paid')
			 WHERE id = ?`,
		).run(made.id);
		expect(await cancel(made.id)).toMatchObject({ status: 409, body: { error: 'already_restocked' } });
		expect(copies('products', mug).live.stock).toBe(5);
	});

	it('puts no stock back into a product whose update rule refuses the admin', async () => {
		const ruled = {
			...products,
			access: { read: 'public', update: ({ doc }: { doc: Doc | null }) => doc?.title !== 'Locked' },
		} as Collection;
		const { product, order, cancel, copies } = await start(
			configWith({ collections: [ruled, ordersCollection({ currency: 'EUR' })] }),
		);
		const locked = await product({ title: 'Locked', price: eur(1000), stock: 5 });
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([
			{ product: locked, quantity: 1 },
			{ product: mug, quantity: 1 },
		]);
		expect(copies('products', locked).live.stock).toBe(4);
		const res = await cancel(made.id);
		expect(res.status, res.text).toBe(200);
		expect(res.body.restocked).toEqual([{ product: mug, title: 'Mug', quantity: 1 }]);
		expect(res.body.notes).toEqual(['Stock not put back: Locked: you may not change this product']);
		expect(copies('products', locked).live.stock).toBe(4);
		expect(copies('products', mug).live.stock).toBe(5);
	});

	it('changes nothing when a product hook refuses the stock', async () => {
		let refuse = false;
		const guarded = {
			...products,
			hooks: {
				beforeChange: [
					({ cancel }: { cancel: (reason: string) => never }) => {
						if (refuse) cancel('Stock is managed elsewhere');
					},
				],
			},
		} as Collection;
		const { product, order, cancel, copies } = await start(
			configWith({ collections: [guarded, ordersCollection({ currency: 'EUR' })] }),
		);
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const made = await order([{ product: mug, quantity: 2 }]);
		refuse = true;
		const res = await cancel(made.id);
		expect(res).toMatchObject({ status: 422, body: { error: 'cancelled', reason: 'Stock is managed elsewhere' } });
		expect(copies('orders', made.id).live.state).toBe('paid');
		expect(copies('products', mug).live.stock).toBe(3);
	});
});

describe('GET /api/shop/orders', () => {
	it("lists a visitor's own orders only, newest first, without the customer's details", async () => {
		const { product, order, visitor, send, admin, clock } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 50, sku: 'MUG-1' });
		const vera = await visitor('vera@example.test');
		const otto = await visitor('otto@example.test');
		const first = await order([{ product: mug, quantity: 1 }], vera.token);
		clock.now += 60_000;
		const theirs = await order([{ product: mug, quantity: 2 }], otto.token);
		clock.now += 60_000;
		const second = await order([{ product: mug, quantity: 3 }], vera.token);
		await order([{ product: mug, quantity: 1 }]);
		void theirs;

		// nothing in the request picks the visitor
		for (const query of [
			'',
			`?visitor=${otto.id}`,
			`?where[visitor][eq]=${otto.id}`,
			'?constructor=1&__proto__[visitor]=x',
			'?limit=constructor',
		]) {
			const res = await send('GET', `/api/shop/orders${query}`, undefined, vera.token);
			expect(res.status, query).toBe(200);
			expect(
				res.body.docs.map((d: Doc) => d.id),
				query,
			).toEqual([second.id, first.id]);
		}
		const res = await send('GET', '/api/shop/orders', undefined, vera.token);
		expect(res.body.next).toBeNull();
		expect(res.body.docs[0]).toEqual({
			id: second.id,
			createdAt: expect.any(String),
			state: 'paid',
			total: eur(3000),
			tax: null,
			shippingCost: null,
			refunded: eur(0),
			lines: [{ title: 'Mug', sku: 'MUG-1', variant: null, quantity: 3, unit: eur(1000), total: eur(3000) }],
		});
		for (const hidden of ['buyer@example.test', 'Secret Lane', 'pi_', 'cs_test', 'Ada Buyer', vera.id])
			expect(res.text, hidden).not.toContain(hidden);
		expect((await send('GET', '/api/shop/orders', undefined, otto.token)).body.docs.map((d: Doc) => d.id)).toEqual([
			theirs.id,
		]);

		const key = (await send('POST', '/api/keys', { name: 'all', access: 'read' }, admin)).body.key as string;
		expect((await send('GET', '/api/shop/orders')).status).toBe(401);
		expect((await send('GET', '/api/shop/orders', undefined, admin)).status).toBe(403);
		expect((await send('GET', '/api/shop/orders', undefined, key)).status).toBe(403);
	});

	it('pages with a cursor, at most 50 at a time', async () => {
		const { visitor, send, admin } = await start();
		const vera = await visitor('vera@example.test');
		const made: string[] = [];
		for (let i = 0; i < 53; i++) {
			const res = await send(
				'POST',
				'/api/orders?publish=1',
				{
					state: 'paid',
					checkout: `cs_hand_${i}`,
					email: 'vera@example.test',
					visitor: vera.id,
					lines: [],
					total: eur(100 + i),
					refunded: eur(0),
				},
				admin,
			);
			made.push(res.body.id);
		}
		const all = await send('GET', '/api/shop/orders?limit=500', undefined, vera.token);
		expect(all.body.docs).toHaveLength(50);
		const seen = all.body.docs.map((d: Doc) => d.id);
		const rest = await send('GET', `/api/shop/orders?limit=50&after=${all.body.next}`, undefined, vera.token);
		expect(rest.body).toMatchObject({ next: null });
		seen.push(...rest.body.docs.map((d: Doc) => d.id));
		expect(seen.sort()).toEqual([...made].sort());
		const two = await send('GET', '/api/shop/orders?limit=2', undefined, vera.token);
		expect(two.body.docs).toHaveLength(2);
		for (const after of ['nope', 'constructor', Buffer.from('[1,2]').toString('base64url')])
			expect((await send('GET', `/api/shop/orders?after=${after}`, undefined, vera.token)).status, after).toBe(400);
	});

	it('leaves out an order whose draft or published copy names another visitor, or that is not published', async () => {
		const { visitor, send, admin } = await start();
		const vera = await visitor('vera@example.test');
		const body = (checkout: string) => ({
			state: 'paid',
			checkout,
			email: 'vera@example.test',
			visitor: vera.id,
			lines: [],
			total: eur(100),
			refunded: eur(0),
		});
		const moved = (await send('POST', '/api/orders?publish=1', body('cs_a'), admin)).body.id;
		await send('POST', '/api/orders', body('cs_b'), admin);
		const kept = (await send('POST', '/api/orders?publish=1', body('cs_c'), admin)).body.id;
		expect((await send('PATCH', `/api/orders/${moved}`, { visitor: 'someone-else' }, admin)).status).toBe(200);
		const res = await send('GET', '/api/shop/orders', undefined, vera.token);
		expect(res.body.docs.map((d: Doc) => d.id)).toEqual([kept]);
	});
});

describe('GET /api/auth/me with a shop', () => {
	it("names the shop's collections and currency, and whether the user may refund and cancel", async () => {
		const { send, admin, join } = await start();
		const editor = await join('editor');
		const mine = await send('GET', '/api/auth/me', undefined, admin);
		expect(mine.body.shop).toEqual({ products: 'products', orders: 'orders', currency: 'EUR', manage: true });
		const theirs = await send('GET', '/api/auth/me', undefined, editor);
		expect(theirs.body.shop).toEqual({ products: 'products', orders: 'orders', currency: 'EUR', manage: false });
		for (const text of [mine.text, theirs.text]) {
			expect(text).not.toContain(KEY);
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain('shop.example');
			expect(text).not.toContain('STRIPE');
		}
	});
});
