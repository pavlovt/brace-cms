// A visitor's privacy requests and the shop: their orders are in their data export, deleting the account keeps the
// orders but unlinks them, and a completed checkout loses its buyer's email and visitor link after the retention.
// Stripe is a fake; its webhook is the real route.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, ordersCollection, productFields, type Collection, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';
import { createShopPrivacy, privacyLimits } from './shop-privacy.ts';

const KEY = 'sk_test_zqxj-privacy-test-key-1234567890';
const SECRET = 'whsec_zqxj-privacy-signing-secret-1234567890';
const START = Date.parse('2026-12-18T10:00:00.000Z');
const DAY = 86_400_000;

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
	confirmation: false,
};
const common = {
	email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: {
		links: { verify: 'https://shop.example/verify?t={token}', reset: 'https://shop.example/reset?t={token}' },
	},
};
const withShop = () =>
	defineConfig({ ...common, collections: [products, ordersCollection({ currency: 'EUR' })], shop });
const withoutShop = () => defineConfig({ ...common, collections: [products] });

type Doc = Record<string, any>;

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
	vi.restoreAllMocks();
});

const eur = (amount: number) => ({ amount, currency: 'EUR' });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const signatureOf = (body: string, t: number) => createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
const PASSWORD = 'visitor-pass-1';

let events = 0;
const eventOf = (type: string, object: unknown) => ({
	id: `evt_privacy_${++events}`,
	object: 'event',
	created: Math.floor(START / 1000),
	livemode: false,
	type,
	data: { object },
});

async function start(config: Config = withShop()) {
	const clock = { now: START };
	let sessions = 0;
	const refunds: URLSearchParams[] = [];
	const stripeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		if (String(input).endsWith('/checkout/sessions')) {
			sessions++;
			return Response.json({ id: `cs_test_${sessions}`, url: `https://checkout.stripe.com/c/pay/cs_test_${sessions}` });
		}
		const form = new URLSearchParams(String(init?.body));
		refunds.push(form);
		return Response.json({
			id: `re_test_${refunds.length}`,
			object: 'refund',
			amount: Number(form.get('amount')),
			currency: 'eur',
			payment_intent: form.get('payment_intent'),
			status: 'succeeded',
		});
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
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		return { status: res.status, text, body: text ? JSON.parse(text) : null };
	};
	const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
		.token as string;
	/** A verified visitor, signed in. */
	const visitor = async (email: string) => {
		await send('POST', '/api/visitors/signup', { email, password: PASSWORD, profile: {} });
		await tick();
		const token = decodeURIComponent(mails.at(-1)?.text.match(/t=([\w%-]+)/)?.[1] ?? '');
		await send('POST', '/api/visitors/verify/confirm', { token, password: PASSWORD });
		const login = await send('POST', '/api/visitors/login', { email, password: PASSWORD });
		const me = await send('GET', '/api/visitors/me', undefined, login.body.token);
		return { token: login.body.token as string, id: me.body.id as string };
	};
	const product = async (data: Record<string, unknown>) => {
		const res = await send('POST', '/api/products?publish=1', data, admin);
		expect(res.status, res.text).toBe(201);
		return res.body.id as string;
	};
	const rows = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Record<string, any>[];
	let callers = 0;
	/** A checkout as a customer opens one, not yet paid. */
	const checkout = async (items: { product: string; quantity: number }[], token = '') => {
		const res = await app.request('/api/shop/checkout', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-forwarded-for': `10.3.0.${++callers}`,
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: JSON.stringify({ items }),
		});
		const made = (await res.json()) as { id: string };
		expect(res.status, JSON.stringify(made)).toBe(201);
		return rows('SELECT id, session, total FROM checkouts WHERE id = ?', made.id)[0];
	};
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
	const paid = (co: Doc, buyer: string) =>
		deliver(
			eventOf('checkout.session.completed', {
				id: co.session,
				object: 'checkout.session',
				client_reference_id: co.id,
				payment_status: 'paid',
				currency: 'eur',
				amount_subtotal: co.total,
				amount_total: co.total,
				total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
				customer_details: { email: buyer, name: `Name of ${buyer}`, address: null },
				shipping_details: { name: 'Ada', address: { line1: '1 Secret Lane', city: 'Sofia', country: 'BG' } },
				payment_intent: `pi_${co.session}`,
				livemode: false,
			}),
		);
	/** An order as a customer makes one: a checkout, then Stripe's signed word that it was paid. */
	const order = async (items: { product: string; quantity: number }[], buyer: string, token = '') => {
		const co = await checkout(items, token);
		await paid(co, buyer);
		const [row] = rows('SELECT order_id FROM checkouts WHERE id = ?', co.id);
		return {
			id: row.order_id as string,
			checkout: co.id as string,
			session: co.session as string,
			total: co.total as number,
			paymentIntent: `pi_${co.session}`,
		};
	};
	const copies = (id: string) => {
		const [r] = rows('SELECT data, published, revision FROM entries WHERE collection = ? AND id = ?', 'orders', id);
		return { draft: JSON.parse(r.data) as Doc, live: JSON.parse(r.published) as Doc, revision: r.revision as number };
	};
	return { app, db, clock, send, admin, visitor, product, checkout, order, paid, rows, copies, refunds };
}

describe("a visitor's data export, with a shop", () => {
	it('has their orders and checkouts with their own email, name and address, and nothing internal', async () => {
		const { send, admin, visitor, product, order, checkout } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const made = await order([{ product: mug, quantity: 2 }], 'vera.buyer@example.test', vera.token);
		// a note the owner keeps, and the payment ids, are not for the customer
		expect((await send('POST', `/api/shop/orders/${made.id}/cancel`, undefined, admin)).status).toBe(200);
		await checkout([{ product: mug, quantity: 1 }], vera.token);

		const res = await send('GET', '/api/visitors/me/export', undefined, vera.token);
		expect(res.status, res.text).toBe(200);
		const [one] = res.body.orders;
		expect(res.body.orders).toHaveLength(1);
		expect(one).toMatchObject({
			id: made.id,
			state: 'cancelled',
			email: 'vera.buyer@example.test',
			name: 'Name of vera.buyer@example.test',
			shippingAddress: { name: 'Ada', address: { line1: '1 Secret Lane', city: 'Sofia', country: 'BG' } },
			total: eur(2000),
			lines: [{ title: 'Mug', quantity: 2, unit: eur(1000), total: eur(2000) }],
		});
		expect(one).not.toHaveProperty('note');
		expect(one).not.toHaveProperty('checkout');
		expect(one).not.toHaveProperty('paymentIntent');
		expect(res.text).not.toContain('put back in stock');
		expect(res.text).not.toContain(made.paymentIntent);
		expect(res.text).not.toContain(made.checkout);
		expect(res.text).not.toContain('cs_test_');
		// both checkouts: the paid one and the open one
		expect(res.body.checkouts).toHaveLength(2);
		expect(res.body.checkouts.map((c: Doc) => c.status).sort()).toEqual(['completed', 'pending']);
		for (const checkout of res.body.checkouts) {
			expect(Object.keys(checkout).sort()).toEqual(
				['completedAt', 'createdAt', 'email', 'ip', 'lines', 'status', 'total'].sort(),
			);
		}
		const open = res.body.checkouts.find((c: Doc) => c.status === 'pending');
		expect(open.lines).toEqual([
			{ title: 'Mug', sku: null, variant: null, quantity: 1, unit: eur(1000), total: eur(1000) },
		]);
		// the account part of the export is still there
		expect(res.body.account.email).toBe('vera@example.test');
	});

	it("never has another visitor's, or an anonymous buyer's, orders", async () => {
		const { send, visitor, product, order } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const otto = await visitor('otto@example.test');
		const hers = await order([{ product: mug, quantity: 1 }], 'vera.buyer@example.test', vera.token);
		const his = await order([{ product: mug, quantity: 1 }], 'otto.buyer@example.test', otto.token);
		const stranger = await order([{ product: mug, quantity: 1 }], 'stranger@example.test');

		const veras = await send('GET', '/api/visitors/me/export', undefined, vera.token);
		expect(veras.body.orders.map((o: Doc) => o.id)).toEqual([hers.id]);
		expect(veras.text).not.toContain('otto.buyer@example.test');
		expect(veras.text).not.toContain('stranger@example.test');
		const ottos = await send('GET', '/api/visitors/me/export', undefined, otto.token);
		expect(ottos.body.orders.map((o: Doc) => o.id)).toEqual([his.id]);
		expect(ottos.text).not.toContain(stranger.id);
		expect(ottos.body.checkouts).toHaveLength(1);
	});

	it('never has an order whose published copy names another visitor, whatever its draft says', async () => {
		const { send, admin, visitor, product, order } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const otto = await visitor('otto@example.test');
		const hers = await order([{ product: mug, quantity: 1 }], 'vera.buyer@example.test', vera.token);
		// an admin saves a draft that names Otto, and doesn't publish it
		const saved = await send('PATCH', `/api/orders/${hers.id}`, { visitor: otto.id }, admin);
		expect(saved.status, saved.text).toBe(200);
		const ottos = await send('GET', '/api/visitors/me/export', undefined, otto.token);
		expect(ottos.status).toBe(200);
		expect(ottos.body.orders).toEqual([]);
		expect(ottos.text).not.toContain('vera.buyer@example.test');
		expect(ottos.text).not.toContain('1 Secret Lane');
		// still hers, as the published copy says
		const veras = await send('GET', '/api/visitors/me/export', undefined, vera.token);
		expect(veras.body.orders.map((o: Doc) => o.id)).toEqual([hers.id]);
	});

	it.each(['email', 'lines', 'total'])(
		'keeps %s out of their checkouts when a field rule hides it from them',
		async (ruled) => {
			const orders = ordersCollection({ currency: 'EUR' });
			const rule = { read: ({ user }: { user: unknown }) => user !== null };
			const { send, visitor, product, checkout } = await start(
				defineConfig({
					...common,
					collections: [
						products,
						{ ...orders, fields: orders.fields.map((f) => (f.name === ruled ? { ...f, access: rule } : f)) },
					],
					shop,
				}),
			);
			const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
			const vera = await visitor('vera@example.test');
			await checkout([{ product: mug, quantity: 1 }], vera.token);
			const [open] = (await send('GET', '/api/visitors/me/export', undefined, vera.token)).body.checkouts;
			expect(open).toHaveProperty('status', 'pending');
			expect(open).not.toHaveProperty(ruled);
			expect(Object.keys(open)).toContain(ruled === 'email' ? 'lines' : 'email');
		},
	);

	it('has no orders for a visitor who bought nothing', async () => {
		const { send, visitor, product, order } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		await order([{ product: mug, quantity: 1 }], 'someone@example.test');
		const vera = await visitor('vera@example.test');
		const res = await send('GET', '/api/visitors/me/export', undefined, vera.token);
		expect(res.status).toBe(200);
		expect(res.body.orders).toEqual([]);
		expect(res.body.checkouts).toEqual([]);
	});

	it("is the admin's too, for a request that came by email, and takes no key from the address", async () => {
		const { send, admin, visitor, product, order } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const made = await order([{ product: mug, quantity: 1 }], 'vera.buyer@example.test', vera.token);
		const res = await send('GET', `/api/visitors/${vera.id}/export`, undefined, admin);
		expect(res.status, res.text).toBe(200);
		expect(res.body.orders.map((o: Doc) => o.id)).toEqual([made.id]);
		expect(res.body.orders[0]).not.toHaveProperty('note');
		// a visitor can't ask for another's
		expect((await send('GET', `/api/visitors/${vera.id}/export`, undefined, vera.token)).status).toBe(403);
		for (const key of ['constructor', '__proto__', 'toString']) {
			expect((await send('GET', `/api/visitors/${key}/export`, undefined, admin)).status).toBe(404);
		}
	});
});

describe("deleting a visitor's account, with a shop", () => {
	it('keeps their orders and takes their id out of them and of their checkouts', async () => {
		const { send, admin, visitor, product, order, checkout, rows, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const otto = await visitor('otto@example.test');
		const hers = await order([{ product: mug, quantity: 1 }], 'vera.buyer@example.test', vera.token);
		const his = await order([{ product: mug, quantity: 1 }], 'otto.buyer@example.test', otto.token);
		const open = await checkout([{ product: mug, quantity: 1 }], vera.token);
		const before = copies(hers.id);
		const versionsBefore = rows('SELECT id FROM versions WHERE entry_id = ?', hers.id).length;
		expect(before.draft.visitor).toBe(vera.id);
		expect(before.live.visitor).toBe(vera.id);

		const gone = await send('DELETE', '/api/visitors/me', { password: PASSWORD }, vera.token);
		expect(gone.status, gone.text).toBe(204);
		expect(rows('SELECT id FROM visitors WHERE id = ?', vera.id)).toEqual([]);

		// the order stays whole, for the owner's records, without the link
		const after = copies(hers.id);
		expect(after.draft).not.toHaveProperty('visitor');
		expect(after.live).not.toHaveProperty('visitor');
		expect(after.live).toMatchObject({
			state: 'paid',
			email: 'vera.buyer@example.test',
			name: 'Name of vera.buyer@example.test',
			shippingAddress: { address: { line1: '1 Secret Lane' } },
			total: eur(1000),
		});
		expect(after.revision).toBeGreaterThan(before.revision);
		expect(rows('SELECT count(*) AS n FROM entries WHERE collection = ?', 'orders')[0].n).toBe(2);
		// it is a save like any other: a version of the order without the link
		const versions = rows(
			'SELECT data FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id',
			'orders',
			hers.id,
		);
		expect(versions.length).toBeGreaterThan(versionsBefore);
		expect(JSON.parse(versions.at(-1)!.data)).not.toHaveProperty('visitor');
		// and the checkouts, the open one too
		expect(rows('SELECT visitor_id FROM checkouts WHERE id IN (?, ?)', open.id, hers.checkout)).toEqual([
			{ visitor_id: null },
			{ visitor_id: null },
		]);
		expect(rows('SELECT count(*) AS n FROM checkouts WHERE visitor_id = ?', vera.id)[0].n).toBe(0);
		// nobody else's is touched
		expect(copies(his.id).live.visitor).toBe(otto.id);
		expect(rows('SELECT visitor_id FROM checkouts WHERE id = ?', his.checkout)).toEqual([{ visitor_id: otto.id }]);
		// the audit log says it was done, without the data
		const log = rows("SELECT details FROM audit_log WHERE action = 'privacy.delete'");
		expect(log).toHaveLength(1);
		expect(JSON.stringify(log)).not.toContain('vera.buyer');
		// the admin still reads the order
		expect((await send('GET', `/api/orders/${hers.id}`, undefined, admin)).status).toBe(200);
	});

	it('does the same when an admin deletes the account', async () => {
		const { send, admin, visitor, product, order, rows, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const made = await order([{ product: mug, quantity: 1 }], 'vera.buyer@example.test', vera.token);
		expect((await send('DELETE', `/api/visitors/${vera.id}`, undefined, admin)).status).toBe(204);
		expect(copies(made.id).live).not.toHaveProperty('visitor');
		expect(copies(made.id).live.email).toBe('vera.buyer@example.test');
		expect(rows('SELECT count(*) AS n FROM checkouts WHERE visitor_id = ?', vera.id)[0].n).toBe(0);
	});

	it('deletes a visitor who bought nothing, and a payment that comes in later makes an order without the link', async () => {
		const { send, visitor, product, checkout, paid, rows, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const plain = await visitor('plain@example.test');
		expect((await send('DELETE', '/api/visitors/me', { password: PASSWORD }, plain.token)).status).toBe(204);
		const open = await checkout([{ product: mug, quantity: 1 }], vera.token);
		expect((await send('DELETE', '/api/visitors/me', { password: PASSWORD }, vera.token)).status).toBe(204);
		await paid(open, 'vera.buyer@example.test');
		const [made] = rows('SELECT order_id FROM checkouts WHERE id = ?', open.id);
		expect(copies(made.order_id).live).not.toHaveProperty('visitor');
	});

	it('still deletes when an order cannot be written (a hook refuses it), and says so in the log', async () => {
		let refuse = false;
		const guarded = {
			...ordersCollection({ currency: 'EUR' }),
			hooks: {
				beforeChange: [
					({ cancel }: { cancel: (reason: string) => never }) => {
						if (refuse) cancel('Orders are frozen');
					},
				],
			},
		} as Collection;
		const { send, visitor, product, order, rows, copies } = await start(
			defineConfig({ ...common, collections: [products, guarded], shop }),
		);
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const made = await order([{ product: mug, quantity: 1 }], 'vera.buyer@example.test', vera.token);
		refuse = true;
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect((await send('DELETE', '/api/visitors/me', { password: PASSWORD }, vera.token)).status).toBe(204);
		expect(rows('SELECT id FROM visitors WHERE id = ?', vera.id)).toEqual([]);
		expect(errors.mock.calls.flat().join('\n')).toContain(`order ${made.id} still names a deleted visitor`);
		// the order is as it was, and the checkouts are unlinked all the same
		expect(copies(made.id).live.visitor).toBe(vera.id);
		expect(rows('SELECT count(*) AS n FROM checkouts WHERE visitor_id = ?', vera.id)[0].n).toBe(0);
	});
});

describe('without a shop', () => {
	it('exports and deletes as before, with no orders in the export', async () => {
		const { send, visitor, rows } = await start(withoutShop());
		const vera = await visitor('vera@example.test');
		const res = await send('GET', '/api/visitors/me/export', undefined, vera.token);
		expect(res.status).toBe(200);
		expect(res.body.account.email).toBe('vera@example.test');
		expect(res.body).not.toHaveProperty('orders');
		expect(res.body).not.toHaveProperty('checkouts');
		expect((await send('DELETE', '/api/visitors/me', { password: PASSWORD }, vera.token)).status).toBe(204);
		expect(rows('SELECT id FROM visitors WHERE id = ?', vera.id)).toEqual([]);
	});
});

describe('how long a completed checkout keeps its buyer', () => {
	const stub = {
		orders: ordersCollection({ currency: 'EUR' }),
		entries: {
			get: () => undefined,
			prepare: async () => ({ data: {}, issues: [] }),
			write: async () => ({ ok: true }),
		},
		visible: async (_c: unknown, doc: Doc) => doc,
	};
	/** Starts the shop's privacy code on the app's own database, which prunes once at the start. */
	const prune = (db: Parameters<typeof createShopPrivacy>[0], now: number) =>
		createShopPrivacy(db, { ...stub, now: () => now } as unknown as Parameters<typeof createShopPrivacy>[1]);

	it('is 90 days', () => {
		expect(privacyLimits.keepCheckoutDays).toBe(90);
	});

	it('blanks the email, address and visitor of an old completed checkout, and only of that', async () => {
		const { db, send, visitor, product, order, checkout, clock, rows } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		const old = await order([{ product: mug, quantity: 1 }], 'old@example.test', vera.token);
		clock.now += 60 * DAY;
		const recent = await order([{ product: mug, quantity: 1 }], 'recent@example.test', vera.token);
		const pending = await checkout([{ product: mug, quantity: 1 }], vera.token);
		const email = (id: string) => rows('SELECT email, ip, visitor_id FROM checkouts WHERE id = ?', id)[0];
		db.prepare("UPDATE checkouts SET email = 'old@example.test', ip = '10.9.9.9' WHERE id = ?").run(old.checkout);
		expect(email(old.checkout)).toMatchObject({ email: 'old@example.test', visitor_id: vera.id });

		// 95 days after the first was paid, 35 after the second
		prune(db, START + 95 * DAY);
		expect(email(old.checkout)).toEqual({ email: null, ip: null, visitor_id: null });
		// what a refund or a webhook finds it by stays
		expect(
			rows(
				'SELECT status, session, payment_intent, order_id, total, currency FROM checkouts WHERE id = ?',
				old.checkout,
			)[0],
		).toMatchObject({
			status: 'completed',
			payment_intent: old.paymentIntent,
			order_id: old.id,
			total: 1000,
			currency: 'EUR',
		});
		expect(email(recent.checkout)).toMatchObject({ email: expect.any(String), visitor_id: vera.id });
		// an open checkout is not "completed", whatever its age
		expect(email(pending.id)).toMatchObject({ email: 'vera@example.test', visitor_id: vera.id });

		// pruned rows have no buyer to put in an export
		const res = await send('GET', '/api/visitors/me/export', undefined, vera.token);
		expect(res.body.checkouts).toHaveLength(2);
		// later, the second goes too, and the open one is still not touched
		prune(db, START + 200 * DAY);
		expect(email(recent.checkout)).toEqual({ email: null, ip: null, visitor_id: null });
		expect(email(pending.id)).toMatchObject({ visitor_id: vera.id });
	});

	it('leaves an open checkout with its email, however old', async () => {
		const { db, visitor, product, rows } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 9 });
		const vera = await visitor('vera@example.test');
		db.prepare(
			`INSERT INTO checkouts (id, status, email, visitor_id, lines, total, currency, created_at, expires_at)
			 VALUES ('old-pending', 'pending', 'p@example.test', ?, '[]', 1, 'EUR', ?, ?)`,
		).run(vera.id, new Date(START - 300 * DAY).toISOString(), new Date(START - 299 * DAY).toISOString());
		void mug;
		prune(db, START);
		expect(rows("SELECT email, visitor_id FROM checkouts WHERE id = 'old-pending'")).toEqual([
			{ email: 'p@example.test', visitor_id: vera.id },
		]);
	});

	it('leaves a refund, a cancel and a repeated webhook working on a pruned checkout', async () => {
		const { db, send, admin, product, order, paid, rows, refunds, copies } = await start();
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const refunded = await order([{ product: mug, quantity: 2 }], 'a@example.test');
		const cancelled = await order([{ product: mug, quantity: 1 }], 'b@example.test');
		prune(db, START + 120 * DAY);
		for (const made of [refunded, cancelled])
			expect(rows('SELECT email FROM checkouts WHERE id = ?', made.checkout)).toEqual([{ email: null }]);

		const refund = await send('POST', `/api/shop/orders/${refunded.id}/refund`, { amount: 500 }, admin);
		expect(refund.status, refund.text).toBe(200);
		expect(refunds).toHaveLength(1);
		expect(refunds[0].get('payment_intent')).toBe(refunded.paymentIntent);
		expect(copies(refunded.id).live.refunded).toEqual(eur(500));

		// the stock the order took comes back from the checkout's lines
		const stock = (id: string) => JSON.parse(rows('SELECT published FROM entries WHERE id = ?', id)[0].published).stock;
		const was = stock(mug);
		const cancel = await send('POST', `/api/shop/orders/${cancelled.id}/cancel`, undefined, admin);
		expect(cancel.status, cancel.text).toBe(200);
		expect(stock(mug)).toBe(was + 1);

		// Stripe delivers the same event again: nothing new is made
		const orders = rows('SELECT count(*) AS n FROM entries WHERE collection = ?', 'orders')[0].n;
		await paid({ id: refunded.checkout, session: refunded.session, total: refunded.total }, 'a@example.test');
		expect(rows('SELECT count(*) AS n FROM entries WHERE collection = ?', 'orders')[0].n).toBe(orders);
	});
});
