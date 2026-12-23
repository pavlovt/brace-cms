// The shop's checkout. `POST /api/shop/checkout` prices the lines from the published products, never from the request,
// reserves the stock in one SQLite transaction and opens a Stripe Checkout session, whose page the customer pays on.
// The order is made later, from Stripe's signed webhook; a checkout makes none.
import { allow, handles, chain } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Post } from 'hino';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Collection, Issues, ShopConfig } from '@brace-cms/schema';
import { note } from './audit.ts';
import { batchSize, inBatches } from './db.ts';
import { createSlidingLimiter } from './limits.ts';
import { groups } from './safe-fetch.ts';

/** Where checkout sessions are opened: fixed here, never taken from the config, stored data or a request. */
const stripeSessions = 'https://api.stripe.com/v1/checkout/sessions';
/** The languages Stripe Checkout can show its page in; a locale it doesn't know is not sent, and Stripe picks one. */
const stripeLocales = new Set(
	'bg cs da de el en en-GB es es-419 et fi fil fr fr-CA hr hu id it ja ko lt lv ms mt nb nl pl pt pt-BR ro ru sk sl sv th tr vi zh zh-HK zh-TW'.split(
		' ',
	),
);

/** What a checkout may ask for and hold. See docs/guide/shop.md, "Checkout". */
export const checkoutLimits = {
	/** Lines in one checkout. */
	lines: 20,
	/** Of one line. */
	quantity: 99,
	bodyBytes: 16 * 1024,
	/** How long stock stays reserved: longer than the Stripe session, so it can't be paid for once released. */
	reserveMs: 35 * 60_000,
	/**
	 * How long a checkout whose payment takes days (a bank debit: `processing`) holds its stock, from when Stripe said
	 * it was submitted. The webhook sets it; the sweep ends it.
	 */
	processingMs: 14 * 86_400_000,
	/** The life of the Stripe session; Stripe's least is 30 minutes, and one more keeps a clock a little ahead out of it. */
	sessionSeconds: 31 * 60,
	/** Open (pending) checkouts per address and per signed-in visitor. API keys and users aren't counted. */
	perClient: 5,
	/**
	 * Of one product or variant whose stock is counted, what one address or visitor may hold in its open checkouts,
	 * unless `shop.maxPerCustomer` says otherwise. Not taken from the stock, so the answer tells nothing of it.
	 */
	perCustomer: 10,
	/**
	 * Open checkouts per IPv6 /48, for callers counted by their address: one network is usually given a /48, which holds
	 * 65536 /64s, each its own address to `perClient`. IPv4 has no such cap.
	 */
	perNetwork: 20,
	/** Open checkouts in all, so strangers together can't hold every product's stock for long. */
	pending: 500,
	/**
	 * Of `pending`, what only signed-in visitors, API keys and users may open: guests stop at `pending - forMembers`, so
	 * strangers can't keep a shop's customers out entirely.
	 */
	forMembers: 100,
	/** Tries per address, for callers without an API key or a user's session. */
	rate: { max: 10, windowMs: 10 * 60_000 },
	stripeTimeoutMs: 15_000,
	/** How long an expired or failed checkout is kept, for a late webhook and for looking into problems. */
	keepDays: 30,
	/** The most one Stripe Checkout session may charge, in the smallest unit (Stripe's limit of 8 digits). */
	maxTotal: 99_999_999,
};

type Money = { amount: number; currency: string };
type Item = { product: string; variant: string | null; quantity: number };
/**
 * A line as the checkout stores it in `checkouts.lines`: the fields of a line of `ordersCollection()`, and the id of the
 * variant's row (`variantId`), which the stock is counted by.
 */
export type CheckoutLine = {
	product: string;
	title: string;
	sku?: string;
	variant?: string;
	variantId?: string;
	quantity: number;
	unit: Money;
	total: Money;
};
/** Who is calling, as the server's middleware sets it. */
type Caller = { type: string; site: string | null; visitor?: { id: string; email: string } };
type Doc = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const inLimit = (value: unknown, max: number): value is string =>
	typeof value === 'string' && value.length > 0 && value.length <= max;

/** The body of a checkout, or what is wrong with it. Nothing in it says a price, a title or a currency. */
function parseCheckout(
	body: unknown,
	locales: string[],
): { items: Item[]; email: string | null; locale: string | null } | { issues: Issues } {
	// no prototype: a key comes from the request, and `constructor` or `__proto__` must be keys like any other
	const issues: Issues = Object.create(null);
	const add = (path: string, message: string) => {
		issues[path] = [...(issues[path] ?? []), message];
	};
	if (!isObject(body))
		return { issues: { '': ['Send an object, such as { "items": [{ "product": "<id>", "quantity": 1 }] }'] } };
	for (const key of Object.keys(body))
		if (key !== 'items' && key !== 'email' && !(key === 'locale' && locales.length))
			add(key.slice(0, 100), 'Unknown field');

	let email: string | null = null;
	if (body.email !== undefined && body.email !== null) {
		if (typeof body.email !== 'string' || body.email.length > 254 || !emailShape.test(body.email))
			add('email', 'Must be an email address');
		else email = body.email;
	}

	// the language of the titles Stripe shows and of the pages it sends the customer back to
	let locale: string | null = null;
	if (body.locale !== undefined && locales.length) {
		if (typeof body.locale !== 'string' || !locales.includes(body.locale))
			add('locale', `Must be one of: ${locales.join(', ')}`);
		else locale = body.locale;
	}

	const items: Item[] = [];
	const raw = body.items;
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > checkoutLimits.lines) {
		add('items', `Must be a list of 1 to ${checkoutLimits.lines} items`);
		return { issues };
	}
	const seen = new Set<string>();
	raw.forEach((item: unknown, i) => {
		const at = `items.${i}`;
		if (!isObject(item)) return add(at, 'Must be an object, such as { "product": "<id>", "quantity": 1 }');
		for (const key of Object.keys(item))
			if (key !== 'product' && key !== 'variant' && key !== 'quantity')
				add(`${at}.${key.slice(0, 100)}`, 'Unknown field');
		const { product, variant, quantity } = item;
		if (!inLimit(product, 200)) add(`${at}.product`, 'Must be the id of a product');
		if (variant !== undefined && variant !== null && !inLimit(variant, 200))
			add(`${at}.variant`, 'Must be the name of one of the product’s variants');
		if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > checkoutLimits.quantity)
			add(`${at}.quantity`, `Must be a whole number from 1 to ${checkoutLimits.quantity}`);
		if (typeof product !== 'string') return;
		const name = typeof variant === 'string' ? variant : null;
		// one line per product and variant: the quantity says how many
		const key = JSON.stringify([product, name]);
		if (seen.has(key)) add(at, 'Listed twice: send one line, with the quantity');
		seen.add(key);
		items.push({ product, variant: name, quantity: quantity as number });
	});
	return Object.keys(issues).length ? { issues } : { items, email, locale };
}

/** Stock as stored: null when it isn't counted (empty), undefined when the value is not a whole number of 0 or more. */
const stockIn = (value: unknown): number | null | undefined =>
	value === undefined || value === null
		? null
		: Number.isSafeInteger(value) && (value as number) >= 0
			? (value as number)
			: undefined;

/** The page Stripe sends the customer back to, with the session's id in it unless the address already places it. */
export function successUrlOf(url: string) {
	if (url.includes('{CHECKOUT_SESSION_ID}')) return url;
	const hash = url.indexOf('#');
	const base = hash === -1 ? url : url.slice(0, hash);
	const rest = hash === -1 ? '' : url.slice(hash);
	const join = !base.includes('?') ? '?' : base.endsWith('?') || base.endsWith('&') ? '' : '&';
	return `${base}${join}session_id={CHECKOUT_SESSION_ID}${rest}`;
}

/**
 * Who a stranger is, for their limits: an IPv4 address as it is, an IPv6 one by its /64 (one customer's network
 * usually has a whole /64, and picks any address in it), and an IPv4 address inside IPv6 (`::ffff:a.b.c.d`) as itself.
 */
export function clientOf(address: string | null): string | null {
	if (!address) return null;
	const ip = address.split('%')[0];
	if (isIP(ip) === 4) return ip;
	if (isIP(ip) !== 6) return address.slice(0, 100);
	const g = groups(ip);
	if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff)
		return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
	return `${g
		.slice(0, 4)
		.map((n) => n.toString(16))
		.join(':')}::/64`;
}

/** The /48 an IPv6 client (`clientOf`) is in, as a LIKE pattern of the addresses kept; null for anything else. */
export const networkOf = (client: string | null) =>
	client && /^(?:[0-9a-f]{1,4}:){4}:\/64$/.test(client) ? `${client.split(':').slice(0, 3).join(':')}:%` : null;

export function createShop(
	db: DatabaseSync,
	{
		shop,
		products,
		defaultLocale,
		locales,
		secretKey,
		now,
		addressOf,
		mayRead,
		published,
		visible,
		stripeFetch = fetch,
	}: {
		shop: ShopConfig;
		products: Collection;
		/** The locale a localized title is read in; null without locales. */
		defaultLocale: string | null;
		/** The locales of the site's content, the default one first; empty without locales. */
		locales: string[];
		/** The Stripe secret key, read when it is needed. */
		secretKey: () => string | undefined;
		now: () => number;
		addressOf: (c: Context) => string | null;
		/** Whether the caller may read the products collection, as `GET /api/<products>/:id` decides it. */
		mayRead: (c: Context) => Promise<boolean>;
		/** The published copy of a product in the site, as the public read path finds it; undefined for a draft, trashed or missing one. */
		published: (id: string, site: string | null) => Doc | undefined;
		/** The document without the fields the caller may not read. */
		visible: (c: Context, doc: Doc) => Promise<Doc>;
		/** How Stripe is called; for tests. */
		stripeFetch?: typeof fetch;
	},
) {
	const titleField = products.useAsTitle ?? products.fields.find((f) => f.type === 'text')?.name;
	const limiter = createSlidingLimiter({ ...checkoutLimits.rate, now });
	const iso = (ms: number) => new Date(ms).toISOString();

	const perCustomer = shop.maxPerCustomer ?? checkoutLimits.perCustomer;
	// a processing checkout (a bank debit on its way) ends here too, at the end of its longer time
	const expirePending = db.prepare(
		`UPDATE checkouts SET status = 'expired', ip = NULL WHERE status IN ('pending', 'processing') AND expires_at <= ?`,
	);
	const dropReservations = db.prepare('DELETE FROM reservations WHERE expires_at <= ?');
	// an address is kept only while its checkout is open, for the cap per address
	const forgetAddresses = db.prepare(`UPDATE checkouts SET ip = NULL WHERE ip IS NOT NULL AND status != 'pending'`);
	const prune = db.prepare(
		`DELETE FROM checkouts WHERE id IN (SELECT id FROM checkouts WHERE status IN ('expired', 'failed') AND created_at < ? LIMIT ?)`,
	);
	const countPending = db.prepare(
		`SELECT count(*) AS n, min(expires_at) AS first FROM checkouts WHERE status = 'pending' AND expires_at > ?`,
	);
	const countPendingFrom = db.prepare(
		`SELECT count(*) AS n, min(expires_at) AS first FROM checkouts WHERE status = 'pending' AND expires_at > ? AND ip = ?`,
	);
	const countPendingIn = db.prepare(
		`SELECT count(*) AS n, min(expires_at) AS first FROM checkouts WHERE status = 'pending' AND expires_at > ? AND ip LIKE ?`,
	);
	const countPendingOf = db.prepare(
		`SELECT count(*) AS n, min(expires_at) AS first FROM checkouts WHERE status = 'pending' AND expires_at > ? AND visitor_id = ?`,
	);
	// what open checkouts hold, and those whose payment is on its way
	const reserved = db.prepare(
		`SELECT coalesce(sum(r.quantity), 0) AS n FROM reservations r JOIN checkouts c ON c.id = r.checkout_id
		 WHERE r.product = ? AND r.variant = ? AND r.expires_at > ? AND c.status IN ('pending', 'processing')`,
	);
	// what one address or visitor holds of a product in its open checkouts
	const heldFrom = db.prepare(
		`SELECT coalesce(sum(r.quantity), 0) AS n FROM reservations r JOIN checkouts c ON c.id = r.checkout_id
		 WHERE r.product = ? AND r.variant = ? AND r.expires_at > ? AND c.status = 'pending' AND c.ip = ?`,
	);
	const heldBy = db.prepare(
		`SELECT coalesce(sum(r.quantity), 0) AS n FROM reservations r JOIN checkouts c ON c.id = r.checkout_id
		 WHERE r.product = ? AND r.variant = ? AND r.expires_at > ? AND c.status = 'pending' AND c.visitor_id = ?`,
	);
	const insertCheckout = db.prepare(
		`INSERT INTO checkouts (id, status, site, email, visitor_id, ip, lines, total, currency, created_at, expires_at)
		 VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const insertReservation = db.prepare(
		'INSERT INTO reservations (checkout_id, product, variant, quantity, expires_at) VALUES (?, ?, ?, ?, ?)',
	);
	const setSession = db.prepare(`UPDATE checkouts SET session = ? WHERE id = ? AND status = 'pending'`);
	const setFailed = db.prepare(`UPDATE checkouts SET status = 'failed', ip = NULL WHERE id = ? AND status = 'pending'`);
	const releaseOf = db.prepare('DELETE FROM reservations WHERE checkout_id = ?');

	let prunedAt = 0;
	/**
	 * Ends the checkouts whose time is up and frees their stock. Run on each checkout; what counts as reserved never
	 * depends on it, as every count leaves out what has expired.
	 */
	const sweep = () => {
		const at = now();
		expirePending.run(iso(at));
		dropReservations.run(iso(at));
		forgetAddresses.run();
		if (at - prunedAt < 3_600_000) return;
		prunedAt = at;
		const before = iso(at - checkoutLimits.keepDays * 86_400_000);
		inBatches(db, () => Number(prune.run(before, batchSize).changes));
	};

	/** Marks a checkout failed and frees its stock. */
	const fail = (id: string) => {
		db.exec('BEGIN IMMEDIATE');
		try {
			setFailed.run(id);
			releaseOf.run(id);
			db.exec('COMMIT');
		} catch (e) {
			if (db.isTransaction) db.exec('ROLLBACK');
			throw e;
		}
	};

	/** The key out of Stripe's words before they reach a log. */
	const redact = (text: string) => {
		const key = secretKey();
		const out = key ? text.replaceAll(key, '[secret key]') : text;
		return out.replace(/\b(?:sk|rk)_(?:live|test)_\w+/g, '[secret key]').slice(0, 300);
	};

	type Refusal = { status: 400 | 404 | 409 | 422 | 429; body: Record<string, unknown>; retryAfter?: number };

	/** A line priced from the product's published copy; the price, title and currency come from nowhere else. */
	const lineOf = (
		doc: Doc,
		item: Item,
		i: number,
		locale: string | null,
	): { line: CheckoutLine; stock: number | null; key: string } | Refusal => {
		const notFound: Refusal = { status: 404, body: { error: 'not_found', item: i } };
		const notForSale: Refusal = { status: 422, body: { error: 'not_for_sale', item: i } };
		const variants = Array.isArray(doc.variants) ? doc.variants.filter(isObject) : [];
		let variant: Record<string, unknown> | undefined;
		if (item.variant !== null) {
			const named = variants.filter((row) => row.name === item.variant);
			if (!named.length) return notFound;
			// two rows of one name: which one is meant can't be told
			if (named.length > 1) return notForSale;
			variant = named[0];
		} else if (variants.length) {
			const issues: Issues = Object.create(null);
			issues[`items.${i}.variant`] = ['Choose one of the product’s variants'];
			return { status: 400, body: { error: 'invalid', issues } };
		}

		const own = variant && variant.price !== undefined && variant.price !== null ? variant.price : doc.price;
		if (
			!isObject(own) ||
			!Number.isSafeInteger(own.amount) ||
			(own.amount as number) <= 0 ||
			own.currency !== shop.currency
		)
			return notForSale;
		const unit = own.amount as number;
		const stock = stockIn(variant ? variant.stock : doc.stock);
		if (stock === undefined) return notForSale;
		const total = unit * item.quantity;
		if (!Number.isSafeInteger(total)) return { status: 422, body: { error: 'total_too_large' } };

		let title = titleField ? doc[titleField] : undefined;
		if (defaultLocale && isObject(title)) {
			const inTheirs = locale && Object.hasOwn(title, locale) ? title[locale] : undefined;
			title = typeof inTheirs === 'string' && inTheirs.trim() ? inTheirs : title[defaultLocale];
		}
		const sku = variant && inLimit(variant.sku, 100) ? variant.sku : inLimit(doc.sku, 100) ? doc.sku : undefined;
		const variantId = variant ? (inLimit(variant.id, 100) ? variant.id : `name:${item.variant}`) : undefined;
		return {
			line: {
				product: item.product,
				title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 500) : item.product,
				...(sku ? { sku } : {}),
				...(variant ? { variant: item.variant!, variantId } : {}),
				quantity: item.quantity,
				unit: { amount: unit, currency: shop.currency },
				total: { amount: total, currency: shop.currency },
			},
			stock,
			key: variantId ?? '',
		};
	};

	/** Stripe's form fields for the session. Every amount and name comes from the lines, which come from the database. */
	const sessionForm = (id: string, lines: CheckoutLine[], email: string | null, locale: string | null) => {
		const form = new URLSearchParams();
		form.append('mode', 'payment');
		form.append('client_reference_id', id);
		form.append('metadata[checkout]', id);
		form.append('payment_intent_data[metadata][checkout]', id);
		// `{locale}` is the customer's language, or the default one
		const at = (url: string) => url.replaceAll('{locale}', locale ?? defaultLocale ?? '');
		form.append('success_url', successUrlOf(at(shop.successUrl)));
		form.append('cancel_url', at(shop.cancelUrl));
		form.append('expires_at', String(Math.floor(now() / 1000) + checkoutLimits.sessionSeconds));
		if (email) form.append('customer_email', email);
		if (locale && stripeLocales.has(locale)) form.append('locale', locale);
		lines.forEach((line, i) => {
			const at = `line_items[${i}]`;
			form.append(`${at}[quantity]`, String(line.quantity));
			form.append(`${at}[price_data][currency]`, shop.currency.toLowerCase());
			form.append(`${at}[price_data][unit_amount]`, String(line.unit.amount));
			const name = line.variant ? `${line.title} – ${line.variant}` : line.title;
			form.append(`${at}[price_data][product_data][name]`, name.slice(0, 250));
		});
		for (const country of shop.shipping?.countries ?? [])
			form.append('shipping_address_collection[allowed_countries][]', country);
		if (shop.tax) form.append('automatic_tax[enabled]', 'true');
		return form;
	};

	/** Opens the Stripe session: its id and the address of its page, or null when Stripe could not be used. */
	const openSession = async (id: string, lines: CheckoutLine[], email: string | null, locale: string | null) => {
		const key = secretKey();
		if (!key) {
			console.error('brace-cms: the Stripe secret key is not set, so no checkout can be opened');
			return null;
		}
		try {
			const res = await stripeFetch(stripeSessions, {
				method: 'POST',
				headers: {
					authorization: `Bearer ${key}`,
					'content-type': 'application/x-www-form-urlencoded',
					'idempotency-key': id,
				},
				body: sessionForm(id, lines, email, locale),
				redirect: 'error',
				signal: AbortSignal.timeout(checkoutLimits.stripeTimeoutMs),
			});
			const text = await res.text();
			let answer: unknown;
			try {
				answer = JSON.parse(text);
			} catch {
				answer = null;
			}
			if (!res.ok) {
				const error = isObject(answer) && isObject(answer.error) ? answer.error : {};
				const words = [error.type, error.code, error.message].filter((w) => typeof w === 'string').join(': ');
				console.error(`brace-cms: Stripe did not open a checkout session: HTTP ${res.status} ${redact(words)}`);
				return null;
			}
			const session = isObject(answer) ? answer.id : undefined;
			const url = isObject(answer) ? answer.url : undefined;
			let page: URL | null = null;
			try {
				page = typeof url === 'string' ? new URL(url) : null;
			} catch {
				// said below
			}
			if (typeof session !== 'string' || !/^cs_\w{1,250}$/.test(session) || page?.protocol !== 'https:') {
				console.error('brace-cms: Stripe answered a checkout session without its id or its https address');
				return null;
			}
			return { session, url: page.href };
		} catch (e) {
			const words = e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error';
			console.error(`brace-cms: Stripe could not be reached to open a checkout session: ${redact(words)}`);
			return null;
		}
	};

	const routes = new Hono();
	const postCheckout = chain(
		bodyLimit({ maxSize: checkoutLimits.bodyBytes, onError: (c) => c.json({ error: 'too_large' }, 413) }),
		handles('/checkout', async (c) => {
			const caller = c.get('principal' as never) as Caller;
			// a key or a user is the site's own server or its staff: their address may be shared by many customers
			const counted = caller.type !== 'key' && caller.type !== 'user' && caller.type !== 'system';
			const address = clientOf(addressOf(c));
			if (counted) {
				const wait = limiter.hit(address ?? '');
				if (wait) return c.json({ error: 'too_many' }, 429, { 'retry-after': String(wait) });
			}
			// JSON only: a page of another site can't send it without the CORS preflight that `cors.origins` answers
			if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? ''))
				return c.json({ error: 'unsupported_media_type', expected: 'application/json' }, 415);
			let body: unknown;
			try {
				body = await c.req.json();
			} catch {
				return c.json({ error: 'invalid_json' }, 400);
			}
			const parsed = parseCheckout(body, locales);
			if ('issues' in parsed) return c.json({ error: 'invalid', issues: parsed.issues }, 400);
			const { items } = parsed;
			// the customer's language; the default one when they name none
			const locale = parsed.locale ?? defaultLocale;
			const site = caller.site;
			const visitor = caller.type === 'visitor' && caller.visitor ? caller.visitor : null;
			const email = parsed.email ?? visitor?.email ?? null;

			// the caller must be able to read each product as GET /api/<products>/:id gives it to them: what they
			// can't see they can't buy, nor learn the price or title of
			if (!(await mayRead(c))) return c.json({ error: 'not_found', item: 0 }, 404);
			const looked = new Map<string, boolean>();
			for (const [i, item] of items.entries()) {
				let ok = looked.get(item.product);
				if (ok === undefined) {
					const doc = published(item.product, site);
					const shown = doc && (await visible(c, doc));
					const hidden = (name: string | undefined) =>
						name !== undefined && doc !== undefined && Object.hasOwn(doc, name) && !Object.hasOwn(shown!, name);
					ok =
						doc !== undefined &&
						Object.hasOwn(shown!, 'price') &&
						!hidden(titleField) &&
						!(hidden('variants') && Array.isArray(doc.variants) && doc.variants.length > 0);
					looked.set(item.product, ok);
				}
				if (!ok) return c.json({ error: 'not_found', item: i }, 404);
			}

			sweep();
			const id = randomUUID();
			const at = now();
			const expiresAt = iso(at + checkoutLimits.reserveMs);
			// one transaction, taking the write lock at once: the counts read are the counts written against
			let outcome: { lines: CheckoutLine[]; total: number } | Refusal;
			db.exec('BEGIN IMMEDIATE');
			try {
				outcome = (() => {
					const live = iso(at);
					const full = (row: { n: number; first: string | null }, cap: number): Refusal | null =>
						row.n >= cap
							? {
									status: 429,
									body: { error: 'too_many_pending' },
									retryAfter: Math.max(1, Math.ceil((Date.parse(row.first ?? '') - at) / 1000) || 1),
								}
							: null;
					const network = counted ? networkOf(address) : null;
					const capped =
						full(
							countPending.get(live) as { n: number; first: string | null },
							// a guest leaves a share for signed-in visitors, keys and users
							counted && !visitor ? checkoutLimits.pending - checkoutLimits.forMembers : checkoutLimits.pending,
						) ??
						(counted && address
							? full(
									countPendingFrom.get(live, address) as { n: number; first: string | null },
									checkoutLimits.perClient,
								)
							: null) ??
						(network
							? full(
									countPendingIn.get(live, network) as { n: number; first: string | null },
									checkoutLimits.perNetwork,
								)
							: null) ??
						(visitor
							? full(
									countPendingOf.get(live, visitor.id) as { n: number; first: string | null },
									checkoutLimits.perClient,
								)
							: null);
					if (capped) return capped;

					const lines: CheckoutLine[] = [];
					const holds: { product: string; key: string; quantity: number }[] = [];
					let total = 0;
					for (const [i, item] of items.entries()) {
						// read again inside the transaction: it may have changed while the rules were asked
						const doc = published(item.product, site);
						if (!doc) return { status: 404, body: { error: 'not_found', item: i } } satisfies Refusal;
						const priced = lineOf(doc, item, i, locale);
						if ('status' in priced) return priced;
						if (priced.stock !== null) {
							const named = (error: string) => {
								const body = { error, item: i, product: item.product };
								return item.variant === null ? body : { ...body, variant: item.variant };
							};
							// asked before the stock, so no quantity above it tells anything of the stock
							const mine = Math.max(
								counted && address ? (heldFrom.get(item.product, priced.key, live, address) as { n: number }).n : 0,
								visitor ? (heldBy.get(item.product, priced.key, live, visitor.id) as { n: number }).n : 0,
							);
							if (((counted && address) || visitor) && mine + item.quantity > perCustomer)
								return {
									status: 409,
									body: { ...named('per_customer_limit'), max: perCustomer },
								} satisfies Refusal;
							const held = (reserved.get(item.product, priced.key, live) as { n: number }).n;
							if (priced.stock - held < item.quantity)
								return { status: 409, body: named('out_of_stock') } satisfies Refusal;
							holds.push({ product: item.product, key: priced.key, quantity: item.quantity });
						}
						lines.push(priced.line);
						total += priced.line.total.amount;
					}
					if (!Number.isSafeInteger(total) || total > checkoutLimits.maxTotal)
						return { status: 422, body: { error: 'total_too_large' } } satisfies Refusal;

					insertCheckout.run(
						id,
						site,
						email,
						visitor?.id ?? null,
						counted ? address : null,
						JSON.stringify(lines),
						total,
						shop.currency,
						iso(at),
						expiresAt,
					);
					for (const hold of holds) insertReservation.run(id, hold.product, hold.key, hold.quantity, expiresAt);
					return { lines, total };
				})();
				db.exec('COMMIT');
			} catch (e) {
				if (db.isTransaction) db.exec('ROLLBACK');
				throw e;
			}
			if ('status' in outcome) {
				const headers: Record<string, string> = outcome.retryAfter ? { 'retry-after': String(outcome.retryAfter) } : {};
				return c.json(outcome.body, outcome.status, headers);
			}

			// outside the transaction: Stripe takes its time, and the reservation already holds the stock
			const opened = await openSession(id, outcome.lines, email, locale);
			if (!opened) {
				fail(id);
				return c.json({ error: 'payment_provider_error' }, 502);
			}
			setSession.run(opened.session, id);
			note(c, {
				action: 'shop.checkout',
				collection: 'shop',
				entryId: id,
				// a guest's or visitor's address is kept with the checkout only while it is open, not for the log's year
				withoutAddress: counted,
				details: {
					session: opened.session,
					total: outcome.total,
					currency: shop.currency,
					lines: outcome.lines.length,
				},
			});
			return c.json({ id, url: opened.url }, 201);
		}),
	);

	routes.post('/checkout', postCheckout);
	const handlers = { postCheckout };

	return { routes, handlers, sweep };
}

export const SHOP = createToken<ReturnType<typeof createShop>>('shop');

@Controller('api/shop')
@UseGuards(allow('caller'))
export class ShopController {
	private handlers = inject(SHOP).handlers;

	@Post('checkout')
	postCheckout(_: unknown, c: Context) {
		return this.handlers.postCheckout(c);
	}
}
