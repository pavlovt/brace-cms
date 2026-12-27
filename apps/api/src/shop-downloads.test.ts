// Digital downloads: the files of a product are given to the orders that bought it, by links signed for one file and
// one order. The order is asked every time a link is opened, and each file opens a limited number of times.
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { defineConfig, ordersCollection, productFields, type Collection, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';

const KEY = 'sk_test_zqxj-downloads-test-key-1234567890';
const SECRET = 'whsec_zqxj-downloads-signing-secret-1234567890';
const START = Date.parse('2026-12-19T10:30:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const products: Collection = {
	slug: 'products',
	useAsTitle: 'title',
	access: { read: 'public' },
	fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR', downloads: true })],
};
const shop = {
	products: 'products',
	orders: 'orders',
	currency: 'EUR',
	successUrl: 'https://shop.example/thanks',
	cancelUrl: 'https://shop.example/cart',
};
const configWith = (over: Partial<Config> = {}, shopOver: Record<string, unknown> = {}) =>
	defineConfig({
		email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
		visitors: {
			links: { verify: 'https://shop.example/verify?t={token}', reset: 'https://shop.example/reset?t={token}' },
		},
		collections: [products, ordersCollection({ currency: 'EUR' })],
		shop: { ...shop, confirmation: false, ...shopOver },
		...over,
	});

type Doc = Record<string, any>;

const dirs: string[] = [];
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const eur = (amount: number) => ({ amount, currency: 'EUR' });
const tick = () => new Promise((resolve) => setImmediate(resolve));
let events = 0;

async function start(config: Config = configWith()) {
	const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
	dirs.push(dir);
	const clock = { now: START };
	let sessions = 0;
	const stripeFetch = (async () => {
		sessions++;
		return Response.json({ id: `cs_test_${sessions}`, url: `https://checkout.stripe.com/c/pay/cs_test_${sessions}` });
	}) as typeof fetch;
	const db = openDb(':memory:');
	const mails: Message[] = [];
	const app = await createApp({
		config,
		db,
		uploadsDir: dir,
		env: { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: SECRET },
		stripeFetch,
		webhookFetch: (async () => new Response('ok')) as typeof fetch,
		now: () => clock.now,
		sendEmail: async (_smtp, message) => void mails.push(message),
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
	/** A private file in the media library. */
	const upload = async (name: string) => {
		const form = new FormData();
		form.set('file', new File([`the text of ${name}`], name, { type: 'text/plain' }));
		form.set('private', '1');
		const res = await app.request('/api/media', {
			method: 'POST',
			body: form,
			headers: { authorization: `Bearer ${admin}` },
		});
		expect(res.status, name).toBe(201);
		return (await res.json()) as { id: string; filename: string; url: string };
	};
	/** A verified visitor, signed in. */
	const visitor = async (email: string) => {
		await send('POST', '/api/visitors/signup', { email, password: 'visitor-pass-1', profile: {} });
		await tick();
		const token = decodeURIComponent(mails.at(-1)?.text.match(/t=([\w%-]+)/)?.[1] ?? '');
		await send('POST', '/api/visitors/verify/confirm', { token, password: 'visitor-pass-1' });
		const login = await send('POST', '/api/visitors/login', { email, password: 'visitor-pass-1' });
		return login.body.token as string;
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
		const signature = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
		const res = await app.request('/api/shop/stripe', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${signature}` },
			body: raw,
		});
		expect(res.status, await res.text()).toBe(200);
	};
	const eventOf = (type: string, object: unknown) => ({
		id: `evt_dl_${++events}`,
		object: 'event',
		created: Math.floor(START / 1000),
		livemode: false,
		type,
		data: { object },
	});
	let callers = 0;
	/** An order as a customer makes one: a checkout, then Stripe's signed word that it was paid. */
	const order = async (items: { product: string; quantity: number }[], token = '') => {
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
		const [co] = rows('SELECT id, session, total FROM checkouts WHERE id = ?', made.id);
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
				payment_intent: `pi_${co.session}`,
				livemode: false,
			}),
		);
		await tick();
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
	/** The orders a visitor sees, by id. */
	const mine = async (token: string) => {
		const res = await send('GET', '/api/shop/orders', undefined, token);
		expect(res.status, res.text).toBe(200);
		return new Map((res.body.docs as Doc[]).map((doc) => [doc.id as string, doc]));
	};
	/** The files one of a visitor's orders gives. */
	const filesOf = async (token: string, id: string) => ((await mine(token)).get(id)?.downloads ?? []) as Doc[];
	const open = (path: string, method = 'GET') => app.request(path, { method });
	return { app, db, clock, mails, send, admin, upload, visitor, product, order, refunded, mine, filesOf, open, rows };
}

describe('the files of a paid order', () => {
	it('are listed for the buyer with links that open them, and for nobody else', async () => {
		const { upload, product, visitor, order, mine, filesOf, open, send, admin } = await start();
		const book = await upload('book.txt');
		const notes = await upload('notes.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id, notes.id] });
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const vera = await visitor('vera@example.test');
		const otto = await visitor('otto@example.test');
		const bought = await order(
			[
				{ product: ebook, quantity: 2 },
				{ product: mug, quantity: 1 },
			],
			vera,
		);
		const other = await order([{ product: mug, quantity: 1 }], otto);

		const files = (await mine(vera)).get(bought.id)?.downloads as Doc[];
		expect(files).toEqual([
			{
				filename: 'book.txt',
				mimeType: 'text/plain',
				size: 20,
				url: expect.stringMatching(
					new RegExp(`^/uploads/${book.id}/book\\.txt\\?expires=\\d+&sig=[\\w-]{43}&order=${bought.id}$`),
				),
				expiresAt: expect.stringMatching(/^2026-12-19T1[12]:00:00\.000Z$/),
				remaining: 10,
			},
			expect.objectContaining({ filename: 'notes.txt', remaining: 10 }),
		]);
		const served = await open(files[0].url);
		expect(served.status).toBe(200);
		expect(await served.text()).toBe('the text of book.txt');
		expect(served.headers.get('cache-control')).toBe('private, no-store');
		// looking is not downloading
		expect((await open(files[0].url, 'HEAD')).status).toBe(200);
		expect((await filesOf(vera, bought.id)).map((f) => f.remaining)).toEqual([9, 10]);

		// an order of something else gives nothing, and nothing of another buyer's is in the list
		const ottos = await mine(otto);
		expect(ottos.get(other.id)?.downloads).toEqual([]);
		expect(JSON.stringify([...ottos.values()])).not.toContain('/uploads/');

		// the products give the files to nobody but staff: not to a stranger, a visitor (a buyer included) or a key
		const key = (await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin)).body.key as string;
		for (const token of ['', vera, otto, key]) {
			const res = await send('GET', `/api/products/${ebook}?depth=1`, undefined, token);
			expect(res.status).toBe(200);
			expect(res.body).not.toHaveProperty('downloads');
			expect(res.text).not.toContain('sig=');
			expect(res.text).not.toContain(book.id);
		}
		const staff = await send('GET', `/api/products/${ebook}?depth=1&draft=1`, undefined, admin);
		expect(staff.body.downloads.map((f: Doc) => f.id)).toEqual([book.id, notes.id]);
	});

	it('open a limited number of times for each order', async () => {
		const { upload, product, visitor, order, filesOf, open, rows } = await start(
			configWith({}, { downloads: { times: 2 } }),
		);
		const book = await upload('book.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id] });
		const vera = await visitor('vera@example.test');
		const first = await order([{ product: ebook, quantity: 1 }], vera);
		const second = await order([{ product: ebook, quantity: 1 }], vera);
		const linkOf = async (id: string) => (await filesOf(vera, id))[0];

		const link = (await linkOf(first.id)).url as string;
		expect((await open(link)).status).toBe(200);
		expect((await open(link, 'HEAD')).status).toBe(200);
		expect((await open(link)).status).toBe(200);
		const third = await open(link);
		expect(third.status).toBe(410);
		expect(await third.json()).toEqual({ error: 'used_up' });
		expect((await open(link, 'HEAD')).status).toBe(410);
		expect((await linkOf(first.id)).remaining).toBe(0);
		// a fresh link of the same order is no way around it, and the other order has its own count
		expect((await open((await linkOf(first.id)).url)).status).toBe(410);
		expect((await linkOf(second.id)).remaining).toBe(2);
		expect((await open((await linkOf(second.id)).url)).status).toBe(200);
		expect(rows('SELECT order_id, count FROM downloads ORDER BY count')).toEqual([
			{ order_id: second.id, count: 1 },
			{ order_id: first.id, count: 2 },
		]);
	});

	it('are taken back by a refund, a cancel, or a state that staff saved', async () => {
		const { upload, product, visitor, order, refunded, mine, filesOf, open, send, admin } = await start();
		const book = await upload('book.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id] });
		const vera = await visitor('vera@example.test');
		const linkOf = async (id: string) => (await filesOf(vera, id))[0]?.url as string;

		// a part of the money back leaves the files, all of it takes them
		const one = await order([{ product: ebook, quantity: 1 }], vera);
		const link = await linkOf(one.id);
		await refunded(one.paymentIntent, 100);
		expect((await open(link)).status).toBe(200);
		await refunded(one.paymentIntent, one.total);
		expect((await open(link)).status).toBe(404);
		expect((await open(link, 'HEAD')).status).toBe(404);
		expect((await mine(vera)).get(one.id)?.downloads).toEqual([]);

		const two = await order([{ product: ebook, quantity: 1 }], vera);
		const second = await linkOf(two.id);
		expect((await open(second)).status).toBe(200);
		expect((await send('POST', `/api/shop/orders/${two.id}/cancel`, {}, admin)).status).toBe(200);
		expect((await open(second)).status).toBe(404);
		expect((await mine(vera)).get(two.id)?.downloads).toEqual([]);

		// a draft that says the order is cancelled is enough, before anyone publishes it; fulfilled keeps the files
		const three = await order([{ product: ebook, quantity: 1 }], vera);
		const third = await linkOf(three.id);
		expect((await send('PATCH', `/api/orders/${three.id}?publish=1`, { state: 'fulfilled' }, admin)).status).toBe(200);
		expect((await open(third)).status).toBe(200);
		expect((await send('PATCH', `/api/orders/${three.id}`, { state: 'cancelled' }, admin)).status).toBe(200);
		expect((await open(third)).status).toBe(404);
	});

	it('are the files the product has now', async () => {
		const { upload, product, visitor, order, mine, filesOf, open, send, admin } = await start();
		const book = await upload('book.txt');
		const second = await upload('second-edition.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id] });
		const vera = await visitor('vera@example.test');
		const bought = await order([{ product: ebook, quantity: 1 }], vera);
		const old = (await filesOf(vera, bought.id))[0].url as string;
		expect((await open(old)).status).toBe(200);

		// a saved draft changes nothing for buyers; the published product does
		expect((await send('PATCH', `/api/products/${ebook}`, { downloads: [second.id] }, admin)).status).toBe(200);
		expect((await open(old)).status).toBe(200);
		expect((await send('PATCH', `/api/products/${ebook}?publish=1`, { downloads: [second.id] }, admin)).status).toBe(
			200,
		);
		expect((await open(old)).status).toBe(404);
		const now = (await mine(vera)).get(bought.id)?.downloads as Doc[];
		expect(now.map((f) => f.filename)).toEqual(['second-edition.txt']);
		expect((await open(now[0].url)).status).toBe(200);

		// a product that is no longer sold still gives its files, and a file it gives can't be deleted from under it
		expect((await send('POST', `/api/products/${ebook}/unpublish`, {}, admin)).status).toBe(200);
		expect((await open(now[0].url)).status).toBe(200);
		expect((await send('DELETE', `/api/media/${second.id}`, undefined, admin)).status).toBe(409);
		expect((await open(now[0].url)).status).toBe(200);
	});
});

describe('a download link', () => {
	it('is for one file and one order, and for a while', async () => {
		const { upload, product, visitor, order, filesOf, open, clock, rows } = await start();
		const book = await upload('book.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id] });
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const vera = await visitor('vera@example.test');
		const bought = await order([{ product: ebook, quantity: 1 }], vera);
		const other = await order([{ product: mug, quantity: 1 }], vera);
		const link = (await filesOf(vera, bought.id))[0].url as string;
		const query = new URLSearchParams(link.split('?')[1]);
		const plain = link.split('?')[0];
		const signed = `${plain}?expires=${query.get('expires')}&sig=${query.get('sig')}`;

		for (const refused of [
			plain,
			signed, // the signature is over the order too
			`${signed}&order=${other.id}`,
			`${signed}&order=`,
			`${signed}&order=__proto__`,
			`${signed}&order=constructor`,
			`${signed}&order=${bought.id}%0A`,
			`${signed}&order[]=${bought.id}`,
			// the library's own link of the file, which staff have, is not a download of the order
			`${plain}?expires=${query.get('expires')}&sig=${new URLSearchParams(book.url.split('?')[1]).get('sig')}&order=${bought.id}`,
		])
			expect((await open(refused)).status, refused).toBe(404);
		expect(rows('SELECT count FROM downloads')).toEqual([]);
		expect((await open(link)).status).toBe(200);
		// a second order in the address is not read: the first is the one that was signed
		expect((await open(`${link}&order=${other.id}`)).status).toBe(200);
		expect(rows('SELECT order_id, count FROM downloads')).toEqual([{ order_id: bought.id, count: 2 }]);

		// within two hours, and not after
		clock.now += HOUR - 60_000;
		expect((await open(link)).status).toBe(200);
		clock.now += 2 * HOUR;
		expect((await open(link)).status).toBe(404);
		expect((await open((await filesOf(vera, bought.id))[0].url)).status).toBe(200);
	});
});

describe('the confirmation email', () => {
	const mailing = (over: Partial<Config> = {}, shopOver: Record<string, unknown> = {}) =>
		configWith({ url: 'https://cms.example/', ...over }, { confirmation: true, ...shopOver });

	it('holds the links for days, for a guest too', async () => {
		const { upload, product, order, mails, open, clock } = await start(mailing({}, { downloads: { days: 3 } }));
		const book = await upload('book.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id] });
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const bought = await order([{ product: ebook, quantity: 1 }]);

		const mail = mails.find((m) => m.subject === 'Your order');
		expect(mail?.to).toEqual(['buyer@example.test']);
		expect(mail?.text).toContain(
			'Your downloads (the links work until 2026-12-22):\nbook.txt: https://cms.example/uploads/',
		);
		const link = mail?.text.match(/book\.txt: https:\/\/cms\.example(\/uploads\/\S+)/)?.[1] ?? '';
		expect(link).toContain(`&order=${bought.id}`);
		expect((await open(link)).status).toBe(200);
		clock.now += 3 * DAY - 60_000;
		expect((await open(link)).status).toBe(200);
		clock.now += 2 * 60_000;
		expect((await open(link)).status).toBe(404);

		// an order with nothing to download says nothing of downloads
		mails.length = 0;
		await order([{ product: mug, quantity: 1 }]);
		expect(mails.find((m) => m.subject === 'Your order')?.text).not.toContain('download');
	});

	it('holds no link when the server does not know its own address', async () => {
		const { upload, product, order, mails } = await start(mailing({ url: undefined }));
		const book = await upload('book.txt');
		const ebook = await product({ title: 'E-book', price: eur(900), downloads: [book.id] });
		await order([{ product: ebook, quantity: 1 }]);
		const mail = mails.find((m) => m.subject === 'Your order');
		expect(mail?.text).toContain('Thank you for your order.');
		expect(mail?.text).not.toContain('download');
		expect(mail?.text).not.toContain('/uploads/');
	});
});

describe('a shop without downloads', () => {
	it('lists orders as before, with nothing about downloads', async () => {
		const plain: Collection = { ...products, fields: [products.fields[0], ...productFields({ currency: 'EUR' })] };
		const { product, visitor, order, mine } = await start(
			configWith({ collections: [plain, ordersCollection({ currency: 'EUR' })] }),
		);
		const mug = await product({ title: 'Mug', price: eur(1000), stock: 5 });
		const vera = await visitor('vera@example.test');
		const bought = await order([{ product: mug, quantity: 1 }], vera);
		expect((await mine(vera)).get(bought.id)).toHaveProperty('state', 'paid');
		expect((await mine(vera)).get(bought.id)).not.toHaveProperty('downloads');
	});
});
