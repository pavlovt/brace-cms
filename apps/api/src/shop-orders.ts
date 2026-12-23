// The shop's orders once they are paid. An admin refunds one through Stripe (`POST /api/shop/orders/:id/refund`) or
// cancels one, which puts its stock back (`POST /api/shop/orders/:id/cancel`), and a signed-in visitor lists their own
// (`GET /api/shop/orders`). See docs/guide/shop.md, "Refunds", "Cancelling an order" and "A visitor's orders".
import { allow, handles, chain } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Get, Post } from 'hino';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { formatMoney, type Collection, type Issues } from '@brace-cms/schema';
import { note } from './audit.ts';
import { lineName, type EntryCopies, type EntryWrite, type ShopEntries, type Taken } from './shop-webhook.ts';

/** Where refunds are made: fixed here, never taken from the config, stored data or a request. */
const stripeRefunds = 'https://api.stripe.com/v1/refunds';

export const orderLimits = {
	/** Of a refund's or a cancel's body, which holds an amount at most. */
	bodyBytes: 1024,
	stripeTimeoutMs: 15_000,
	/** Writes tried again when the order or a product changed meanwhile, such as by Stripe's webhook. */
	tries: 3,
	/** Orders in one page of a visitor's list. */
	list: { default: 20, max: 50 },
};

/** The states an order may be refunded in: a cancelled one too, as cancelling gives no money back. */
export const refundableStates = ['paid', 'fulfilled', 'cancelled'];

type Doc = Record<string, unknown>;
/** Who is calling, as the server's middleware sets it. */
type Caller = { type: string; site: string | null; visitor?: { id: string } };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
/** A key of the object itself: `constructor` or `__proto__` are keys like any other. */
const own = (value: unknown, key: string): unknown =>
	isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const whole = (value: unknown) =>
	Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
/** The amount of a money value in `currency`; undefined for anything else. */
const amountIn = (value: unknown, currency: string) =>
	own(value, 'currency') === currency ? whole(own(value, 'amount')) : undefined;

/**
 * The Idempotency-Key of a refund: the same for the same order, amount and amount refunded before, so a second click
 * or a retry is the same refund at Stripe; a later refund of the rest starts from more refunded, and is a new one.
 */
export const refundKey = (order: string, before: number, amount: number) =>
	`brace-cms-refund-${createHash('sha256')
		.update(JSON.stringify([order, before, amount]))
		.digest('hex')}`;

/**
 * Records a refund of `amount` made when the order had `before` refunded, in one copy of it: `refunded` becomes
 * `before + amount`, never lower than it is (the webhook may have recorded this refund, or more, first) and never
 * above the total, so nothing is counted twice. State `refunded` when it is all of it; a cancelled order stays
 * cancelled. Whether the copy changed.
 */
export function recordRefund(doc: Doc, before: number, amount: number, currency: string) {
	const total = amountIn(own(doc, 'total'), currency);
	if (total === undefined) return false;
	const now = amountIn(own(doc, 'refunded'), currency) ?? 0;
	const target = Math.min(total, before + amount);
	let changed = false;
	if (target > now) {
		doc.refunded = { amount: target, currency };
		changed = true;
	}
	if (Math.max(now, target) >= total && (doc.state === 'paid' || doc.state === 'fulfilled')) {
		doc.state = 'refunded';
		changed = true;
	}
	return changed;
}

/** The body of a refund: an amount in the smallest unit, or none for all that is left. */
export function parseRefund(body: unknown): { amount: number | null } | { issues: Issues } {
	// no prototype: a key comes from the request, and `constructor` or `__proto__` must be keys like any other
	const issues: Issues = Object.create(null);
	if (!isObject(body)) return { issues: { '': ['Send an object, such as { "amount": 1500 }, or nothing'] } };
	for (const key of Object.keys(body)) if (key !== 'amount') issues[key.slice(0, 100)] = ['Unknown field'];
	const amount = own(body, 'amount');
	if (amount !== undefined && amount !== null && (!Number.isSafeInteger(amount) || (amount as number) < 1))
		issues.amount = ['Must be a whole number above 0, in the smallest unit (such as cents)'];
	if (Object.keys(issues).length) return { issues };
	return { amount: typeof amount === 'number' ? amount : null };
}

/**
 * The fields of an order a visitor gets: what they bought and paid, never the note, payment, address or email. A
 * field the owner's rules keep from them (`shown` lacks it) is left out; one the order has no value for is null.
 * Also the base of the visitor's data export (shop-privacy.ts), which adds the visitor's own email, name and address.
 */
export const forVisitor = (doc: Doc, shown: Doc, id: string, createdAt: string) => {
	const money = (value: unknown) => {
		const currency = own(value, 'currency');
		const amount = whole(own(value, 'amount'));
		return typeof currency === 'string' && amount !== undefined ? { amount, currency } : null;
	};
	const text = (value: unknown) => (typeof value === 'string' ? value : null);
	const kept = (name: string) => !Object.hasOwn(doc, name) || Object.hasOwn(shown, name);
	const out: Doc = { id, createdAt };
	if (kept('state')) out.state = text(own(shown, 'state'));
	for (const name of ['total', 'tax', 'shippingCost', 'refunded']) if (kept(name)) out[name] = money(own(shown, name));
	if (kept('lines')) {
		const lines = own(shown, 'lines');
		out.lines = (Array.isArray(lines) ? lines.filter(isObject) : []).map((line) => ({
			title: text(own(line, 'title')) ?? '',
			sku: text(own(line, 'sku')),
			variant: text(own(line, 'variant')),
			quantity: whole(own(line, 'quantity')) ?? 0,
			unit: money(own(line, 'unit')),
			total: money(own(line, 'total')),
		}));
	}
	return out;
};

/** What cancelling says of an order that has no record of its stock: made by hand, imported, or paid before 0.40. */
export const noStockRecord =
	'Stock not put back: there is no record of the stock this order took (it was made by hand, imported, or paid before 0.40)';

/** A checkout's `taken`, read as carefully as anything stored: null when there is none, or it can't be read. */
export function takenOf(text: string | null): Taken[] | null {
	if (text === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed)) return null;
	const out: Taken[] = [];
	for (const item of parsed) {
		const product = own(item, 'product');
		const title = own(item, 'title');
		const variant = own(item, 'variant');
		const variantId = own(item, 'variantId');
		const draft = whole(own(item, 'draft'));
		const live = own(item, 'live') === null ? null : whole(own(item, 'live'));
		if (typeof product !== 'string' || draft === undefined || live === undefined) return null;
		out.push({
			product,
			title: typeof title === 'string' ? title : product,
			...(typeof variant === 'string' && variant ? { variant } : {}),
			...(typeof variantId === 'string' ? { variantId } : {}),
			draft,
			live,
		});
	}
	return out;
}

/** Whether an If-Match header names the revision: as an entry's own writes judge it. */
const matches = (header: string, revision: number) =>
	header.split(',').some((tag) => ['*', String(revision)].includes(tag.trim().replace(/^W\//, '').replaceAll('"', '')));

/** The copy of an order that is its record: the published one, which the webhook made, else the draft. */
const recordOf = (entry: EntryCopies) => entry.live ?? entry.draft;
/** Both copies, the draft and (when published) the live one. */
const copiesOf = (entry: EntryCopies) => (entry.live ? [entry.draft, entry.live] : [entry.draft]);

class Restocked extends Error {}

export function createShopOrders(
	db: DatabaseSync,
	{
		products,
		orders,
		secretKey,
		now,
		entries,
		mayManage,
		mayRestock,
		siteOf,
		visible,
		downloads,
		stripeFetch = fetch,
	}: {
		products: Collection;
		orders: Collection;
		/** The Stripe secret key, read when it is needed. */
		secretKey: () => string | undefined;
		now: () => number;
		entries: ShopEntries;
		/**
		 * Undefined when the caller may refund and cancel the order `id`; else the answer that refuses them (401, 403, or
		 * 404 for an order that isn't there or is another site's).
		 */
		mayManage: (c: Context, id: string) => Promise<Response | undefined>;
		/** Whether the caller may change the product `id`, by the role and the products collection's update rule. */
		mayRestock: (c: Context, id: string) => Promise<boolean>;
		/** The site whose orders a visitor's list holds; null when orders aren't kept per site. */
		siteOf: (c: Context) => string | null;
		/** The order without the fields the caller may not read, by the orders collection's field rules. */
		visible: (c: Context, doc: Doc) => Promise<Doc>;
		/**
		 * For a shop whose products have files to download: the files the order gives its buyer now, with links that
		 * open them for a while; none once it is refunded or cancelled.
		 */
		downloads?: (order: string) => unknown[];
		/** How Stripe is called; for tests. */
		stripeFetch?: typeof fetch;
	},
) {
	const iso = (ms: number) => new Date(ms).toISOString();
	const hasNote = orders.fields.some((f) => f.name === 'note');
	/** Orders being refunded or cancelled now: one action at a time on an order, so a second click waits for none. */
	const busy = new Set<string>();

	// the checkout that made the order: its own record of the payment and of the stock, which no edit of the order
	// changes. An order made by hand or imported has none
	const checkoutOf = db.prepare(
		`SELECT id, payment_intent, charged, currency, taken, restocked_at FROM checkouts
		 WHERE order_id = ? AND status = 'completed'`,
	);
	const markRestocked = db.prepare('UPDATE checkouts SET restocked_at = ? WHERE id = ? AND restocked_at IS NULL');
	const unmarkRestocked = db.prepare('UPDATE checkouts SET restocked_at = NULL WHERE id = ? AND restocked_at = ?');
	type Sale = {
		id: string;
		payment_intent: string | null;
		charged: number | null;
		currency: string;
		taken: string | null;
		restocked_at: string | null;
	};
	const listOf = db.prepare(
		`SELECT id, published, created_at FROM entries
		 WHERE collection = ? AND site IS ? AND published IS NOT NULL
		   AND json_extract(published, '$.visitor') = ? AND json_extract(data, '$.visitor') = ?
		   AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
		 ORDER BY created_at DESC, id DESC LIMIT ?`,
	);

	/** The key out of Stripe's words before they reach a log. */
	const redact = (text: string) => {
		const key = secretKey();
		const out = key ? text.replaceAll(key, '[secret key]') : text;
		return out.replace(/\b(?:sk|rk)_(?:live|test)_\w+/g, '[secret key]').slice(0, 300);
	};

	/** Appends a line to the note of each copy. */
	const addNote = (docs: Doc[], line: string) => {
		if (!hasNote) return;
		for (const doc of docs) {
			const was = typeof doc.note === 'string' ? doc.note.trimEnd() : '';
			doc.note = was ? `${was}\n${line}` : line;
		}
	};

	/** The body, parsed; nothing sent is an empty object. JSON only. */
	const bodyOf = async (c: Context): Promise<{ body: unknown } | { refused: Response }> => {
		const text = await c.req.text();
		if (!text.trim()) return { body: {} };
		if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? ''))
			return { refused: c.json({ error: 'unsupported_media_type', expected: 'application/json' }, 415) };
		try {
			return { body: JSON.parse(text) };
		} catch {
			return { refused: c.json({ error: 'invalid_json' }, 400) };
		}
	};

	/** Runs `action` unless the order has one on its way: a second click is a 409, not a second refund. */
	const alone = async (c: Context, id: string, action: () => Promise<Response>) => {
		if (busy.has(id)) return c.json({ error: 'busy' }, 409);
		busy.add(id);
		try {
			return await action();
		} finally {
			busy.delete(id);
		}
	};

	type Made = { ok: true; id: string; status: string; amount: number } | { ok: false; status: 409 | 502; body: Doc };

	/** Asks Stripe to give `amount` back from the payment. Stripe's own words go to the log only, without the key. */
	const makeRefund = async (
		order: string,
		paymentIntent: string,
		before: number,
		amount: number,
		currency: string,
	): Promise<Made> => {
		const failed: Made = { ok: false, status: 502, body: { error: 'payment_provider_error' } };
		const key = secretKey();
		if (!key) {
			console.error('brace-cms: the Stripe secret key is not set, so no refund can be made');
			return failed;
		}
		const form = new URLSearchParams();
		form.append('payment_intent', paymentIntent);
		form.append('amount', String(amount));
		form.append('metadata[order]', order);
		let res: Response;
		let text: string;
		try {
			res = await stripeFetch(stripeRefunds, {
				method: 'POST',
				headers: {
					authorization: `Bearer ${key}`,
					'content-type': 'application/x-www-form-urlencoded',
					'idempotency-key': refundKey(order, before, amount),
				},
				body: form,
				redirect: 'error',
				signal: AbortSignal.timeout(orderLimits.stripeTimeoutMs),
			});
			text = await res.text();
		} catch (e) {
			const words = e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error';
			console.error(`brace-cms: Stripe could not be reached to refund order ${order}: ${redact(words)}`);
			return failed;
		}
		let answer: unknown;
		try {
			answer = JSON.parse(text);
		} catch {
			answer = null;
		}
		if (!res.ok) {
			const error = own(answer, 'error');
			const words = [own(error, 'type'), own(error, 'code'), own(error, 'message')]
				.filter((w) => typeof w === 'string')
				.join(': ');
			console.error(`brace-cms: Stripe did not refund order ${order}: HTTP ${res.status} ${redact(words)}`);
			// Stripe's code (such as `charge_already_refunded`) says what to do; its message and the rest stay in the log
			const code = own(error, 'code');
			return {
				ok: false,
				status: 502,
				body: {
					error: 'payment_provider_error',
					...(typeof code === 'string' && /^[a-z_]{1,60}$/.test(code) ? { code } : {}),
				},
			};
		}
		const id = own(answer, 'id');
		const status = own(answer, 'status');
		const given = whole(own(answer, 'amount'));
		const unit = own(answer, 'currency');
		if (
			typeof id !== 'string' ||
			!/^(?:re|pyr)_\w{1,250}$/.test(id) ||
			typeof status !== 'string' ||
			given === undefined ||
			given < 1 ||
			typeof unit !== 'string' ||
			unit.toUpperCase() !== currency
		) {
			console.error(`brace-cms: Stripe answered the refund of order ${order} without a refund that can be read`);
			return failed;
		}
		if (status === 'failed') return { ok: false, status: 502, body: { error: 'refund_failed', refund: id } };
		if (status === 'canceled') return { ok: false, status: 409, body: { error: 'refund_canceled', refund: id } };
		if (status !== 'succeeded' && status !== 'pending') {
			// `requires_action`: the customer must do something first; the webhook records it once the money is back
			console.error(`brace-cms: the refund ${id} of order ${order} is ${redact(status)}, so it is not recorded yet`);
			return { ok: false, status: 502, body: { error: 'refund_not_finished', refund: id, state: status.slice(0, 40) } };
		}
		if (given !== amount)
			console.error(`brace-cms: Stripe refunded ${given} of order ${order}, though ${amount} was asked for`);
		return { ok: true, id, status, amount: given };
	};

	/**
	 * Records a refund Stripe made in the order, and the line of its note, through the write path, as the admin: tried
	 * again from what the order is now when it changed meanwhile (the webhook may be recording the same refund). Without
	 * `money` (a refund still pending) only the note. Whether it was written.
	 */
	const recordIn = async (
		c: Context,
		id: string,
		line: string,
		money: { before: number; amount: number; currency: string } | null,
	) => {
		for (let attempt = 1; ; attempt++) {
			const entry = entries.get(orders.slug, id);
			if (!entry) return false;
			const draft = structuredClone(entry.draft);
			const live = entry.live === null ? null : structuredClone(entry.live);
			const docs = live ? [draft, live] : [draft];
			let changed = false;
			if (money)
				for (const doc of docs) changed = recordRefund(doc, money.before, money.amount, money.currency) || changed;
			addNote(docs, line);
			if (!changed && !hasNote) return true;
			const outcome = await entries.write(
				[{ kind: 'update', collection: orders, id, base: entry.revision, data: draft, ...(live ? { live } : {}) }],
				{ inCommit: () => {}, onUndo: () => {} },
				c,
			);
			if (outcome.ok || outcome.saved) return true;
			if (outcome.status === 409 && outcome.body.error === 'conflict' && attempt < orderLimits.tries) continue;
			console.error(
				`brace-cms: the refund of order ${id} was made at Stripe but could not be recorded: ${JSON.stringify(outcome.body).slice(0, 300)}`,
			);
			return false;
		}
	};

	const refund = async (c: Context, id: string, asked: number | null) => {
		const entry = entries.get(orders.slug, id);
		if (!entry) return c.json({ error: 'not_found' }, 404);
		const ifMatch = c.req.header('if-match');
		if (ifMatch && !matches(ifMatch, entry.revision)) return c.json({ error: 'stale', revision: entry.revision }, 412);
		const order = recordOf(entry);
		const state = typeof order.state === 'string' ? order.state : null;
		if (copiesOf(entry).some((doc) => !refundableStates.includes(String(doc.state))))
			return c.json({ error: 'state', state }, 409);
		const currency = own(own(order, 'total'), 'currency');
		const total = typeof currency === 'string' ? amountIn(own(order, 'total'), currency) : undefined;
		const was = own(order, 'refunded');
		const before = was === undefined || was === null ? 0 : amountIn(was, String(currency));
		if (typeof currency !== 'string' || total === undefined || before === undefined)
			return c.json({ error: 'unreadable', fields: ['total', 'refunded'] }, 409);
		// the payment is the one the checkout that made the order took, never what the order's fields say, which anyone
		// who may change orders can edit; an order made by hand or imported has none to refund here
		const sale = checkoutOf.get(id) as Sale | undefined;
		const paymentIntent = sale?.payment_intent;
		if (!sale || typeof paymentIntent !== 'string' || !/^pi_\w{1,250}$/.test(paymentIntent))
			return c.json({ error: 'no_payment' }, 409);
		const named = own(order, 'paymentIntent');
		if ((named !== undefined && named !== null && named !== paymentIntent) || sale.currency !== currency)
			return c.json({ error: 'no_payment' }, 409);
		// never more than was charged, whatever the order's total says
		const remaining = Math.min(total, sale.charged ?? total) - before;
		if (remaining <= 0) return c.json({ error: 'nothing_to_refund' }, 409);
		const amount = asked ?? remaining;
		if (amount > remaining) return c.json({ error: 'amount_too_large', remaining }, 422);

		const made = await makeRefund(id, paymentIntent, before, amount, currency);
		if (!made.ok) {
			note(c, {
				action: 'shop.refund_failed',
				collection: orders.slug,
				entryId: id,
				details: { order: id, amount, currency, error: made.body.error },
				always: true,
			});
			return c.json(made.body, made.status);
		}
		const p = c.get('principal' as never) as { user?: { email?: string } };
		const by = p.user?.email ? ` by ${p.user.email}` : '';
		const given = formatMoney({ amount: made.amount, currency });
		// a pending refund (some payment methods take days) may still fail: it is counted once Stripe's webhook says
		// the money is back, never before
		const pending = made.status !== 'succeeded';
		const written = await recordIn(
			c,
			id,
			pending
				? `${iso(now())}: refund of ${given} asked${by} (Stripe ${made.id}, ${made.status}); counted once Stripe has made it`
				: `${iso(now())}: refunded ${given}${by} (Stripe ${made.id}, ${made.status})`,
			pending ? null : { before, amount: made.amount, currency },
		);
		const recorded = written && !pending;
		note(c, {
			action: 'shop.refund',
			collection: orders.slug,
			entryId: id,
			details: { order: id, amount: made.amount, currency, refund: made.id, status: made.status, recorded },
		});
		const after = entries.get(orders.slug, id);
		const record = after ? recordOf(after) : order;
		return c.json(
			{
				id,
				refund: { id: made.id, status: made.status, amount: made.amount, currency },
				state: record.state,
				refunded: { amount: amountIn(own(record, 'refunded'), currency) ?? before, currency },
				revision: after?.revision ?? null,
				// the money went back, or is on its way (202); when it is not recorded here, the webhook records it once
				// Stripe has made it, and the log says why it wasn't
				recorded,
			},
			pending ? 202 : 200,
		);
	};

	/**
	 * Where a line's stock is counted in one copy of a product: the variant's row when the line has a variant, else
	 * the product. Undefined when the row is gone, or two rows have the name, so which one can't be told.
	 */
	const targetOf = (doc: Doc, line: Pick<Taken, 'variantId'>): Doc | undefined => {
		if (line.variantId === undefined) return doc;
		const rows = Array.isArray(doc.variants) ? doc.variants.filter(isObject) : [];
		const byName = line.variantId.startsWith('name:');
		const found = byName
			? rows.filter((row) => row.name === line.variantId!.slice('name:'.length))
			: rows.filter((row) => row.id === line.variantId);
		return found.length === 1 ? found[0] : undefined;
	};

	/**
	 * The writes that put a cancelled order's stock back: exactly what the webhook took, as the checkout's `taken` keeps
	 * it (`record`), never what the order or its note say. Per product, its draft and live copy, each by what was taken
	 * from it, only where the stock is still counted and the variant's row is still there, and only into a product the
	 * caller may change. No record (an order made by hand, or imported): nothing.
	 */
	const restock = async (c: Context, record: Taken[] | null) => {
		const writes: EntryWrite[] = [];
		const notes: string[] = [];
		const restocked: { product: string; title: string; variant?: string; quantity: number }[] = [];
		if (record === null) {
			notes.push(noStockRecord);
			return { writes, notes, restocked };
		}
		if (!record.some((t) => t.draft > 0 || (t.live ?? 0) > 0)) {
			notes.push('Stock not put back: it was not taken when the order was paid');
			return { writes, notes, restocked };
		}
		const byProduct = new Map<string, Taken[]>();
		for (const t of record) {
			if (t.draft > 0 || (t.live ?? 0) > 0) byProduct.set(t.product, [...(byProduct.get(t.product) ?? []), t]);
			// its product or variant was gone when the order was paid
			else notes.push(`Stock not put back: ${lineName(t)}: it was not taken when the order was paid`);
		}
		for (const [product, sold] of byProduct) {
			const entry = entries.get(products.slug, product);
			if (!entry) {
				notes.push(`Stock not put back: ${lineName(sold[0])} has been deleted`);
				continue;
			}
			// as an editor's save of the product would be: its role and the products collection's update rule
			if (!(await mayRestock(c, product))) {
				notes.push(`Stock not put back: ${lineName(sold[0])}: you may not change this product`);
				continue;
			}
			const draft = structuredClone(entry.draft);
			const live = entry.live === null ? null : structuredClone(entry.live);
			const sellable = live ?? draft;
			let changed = false;
			for (const t of sold) {
				let given = 0;
				let found = false;
				for (const doc of live ? [draft, live] : [draft]) {
					// the live copy gets back what was taken from it; when the product had none then, it was published
					// from the draft since, with the draft's stock
					const amount = doc === live ? (t.live ?? t.draft) : t.draft;
					const target = targetOf(doc, t);
					// the copy on sale says whether the variant is still there
					if (doc === sellable) found = target !== undefined;
					const stock = target === undefined ? undefined : own(target, 'stock');
					if (!amount || target === undefined || !Number.isSafeInteger(stock) || (stock as number) < 0) continue;
					if (!Number.isSafeInteger((stock as number) + amount)) continue;
					target.stock = (stock as number) + amount;
					changed = true;
					if (doc === sellable) given = amount;
				}
				if (!found) notes.push(`Stock not put back: ${lineName(t)}: the variant is gone, or its name is not unique`);
				else if (given)
					restocked.push({ product, title: t.title, ...(t.variant ? { variant: t.variant } : {}), quantity: given });
			}
			if (changed)
				writes.push({
					kind: 'update',
					collection: products,
					id: product,
					base: entry.revision,
					data: draft,
					stock: true,
					...(live ? { live } : {}),
				});
		}
		return { writes, notes, restocked };
	};

	const cancel = async (c: Context, id: string) => {
		const p = c.get('principal' as never) as { user?: { email?: string } };
		const by = p.user?.email ? ` by ${p.user.email}` : '';
		for (let attempt = 1; ; attempt++) {
			const entry = entries.get(orders.slug, id);
			if (!entry) return c.json({ error: 'not_found' }, 404);
			// what the admin saw: a change since (by anyone but this request's own retry) is theirs to look at first
			const ifMatch = c.req.header('if-match');
			if (attempt === 1 && ifMatch && !matches(ifMatch, entry.revision))
				return c.json({ error: 'stale', revision: entry.revision }, 412);
			const order = recordOf(entry);
			// only an order that has not been fulfilled, refunded in full or cancelled already
			if (copiesOf(entry).some((doc) => doc.state !== 'paid'))
				return c.json({ error: 'state', state: order.state }, 409);
			const sale = checkoutOf.get(id) as Sale | undefined;
			// its stock is back already: never twice, whatever its state says now
			if (sale?.restocked_at) return c.json({ error: 'already_restocked' }, 409);
			const plan = await restock(c, sale ? takenOf(sale.taken) : null);
			const draft = structuredClone(entry.draft);
			const live = entry.live === null ? null : structuredClone(entry.live);
			const docs = live ? [draft, live] : [draft];
			for (const doc of docs) doc.state = 'cancelled';
			const put = plan.restocked.reduce((sum, line) => sum + line.quantity, 0);
			addNote(docs, `${iso(now())}: cancelled${by}; ${put} put back in stock; no money refunded`);
			for (const line of plan.notes) addNote(docs, line);
			// the checkout records that its stock is back, in the transaction that puts it back: a second cancel, or the
			// order set back to paid (which the write path then refuses), can't put it back again
			const at = iso(now());
			const marks = sale !== undefined && plan.writes.length > 0;
			let outcome: Awaited<ReturnType<ShopEntries['write']>>;
			try {
				outcome = await entries.write(
					[
						{ kind: 'update', collection: orders, id, base: entry.revision, data: draft, ...(live ? { live } : {}) },
						...plan.writes,
					],
					{
						inCommit: () => {
							if (marks && markRestocked.run(at, sale.id).changes !== 1) throw new Restocked();
						},
						onUndo: () => {
							if (marks) unmarkRestocked.run(sale.id, at);
						},
					},
					c,
				);
			} catch (e) {
				if (e instanceof Restocked) return c.json({ error: 'already_restocked' }, 409);
				throw e;
			}
			if (!outcome.ok && !outcome.saved) {
				if (outcome.status === 409 && outcome.body.error === 'conflict' && attempt < orderLimits.tries) continue;
				// a hook refused, or the entries kept changing: nothing was written
				return c.json(outcome.body, outcome.status as ContentfulStatusCode);
			}
			const total = own(order, 'total');
			const currency = String(own(total, 'currency'));
			const left = (amountIn(total, currency) ?? 0) - (amountIn(own(order, 'refunded'), currency) ?? 0);
			note(c, {
				action: 'shop.cancel',
				collection: orders.slug,
				entryId: id,
				details: { order: id, restocked: plan.restocked.length, quantity: put, notes: plan.notes.length },
			});
			return c.json({
				id,
				state: 'cancelled',
				revision: entries.get(orders.slug, id)?.revision ?? null,
				restocked: plan.restocked,
				notes: plan.notes,
				// cancelling gives no money back: what can still be refunded, through the refund
				refunded: false,
				refundable: { amount: Math.max(0, left), currency },
			});
		}
	};

	const routes = new Hono();
	const limit = bodyLimit({ maxSize: orderLimits.bodyBytes, onError: (c) => c.json({ error: 'too_large' }, 413) });

	const postOrdersIdRefund = chain(
		limit,
		handles('/orders/:id/refund', async (c) => {
			const id = c.req.param('id');
			const refused = await mayManage(c, id);
			if (refused) return refused;
			const read = await bodyOf(c);
			if ('refused' in read) return read.refused;
			const parsed = parseRefund(read.body);
			if ('issues' in parsed) return c.json({ error: 'invalid', issues: parsed.issues }, 400);
			return alone(c, id, () => refund(c, id, parsed.amount));
		}),
	);

	const postOrdersIdCancel = chain(
		limit,
		handles('/orders/:id/cancel', async (c) => {
			const id = c.req.param('id');
			const refused = await mayManage(c, id);
			if (refused) return refused;
			const read = await bodyOf(c);
			if ('refused' in read) return read.refused;
			if (!isObject(read.body))
				return c.json({ error: 'invalid', issues: { '': ['Send an empty object, or nothing'] } }, 400);
			const issues: Issues = Object.create(null);
			for (const key of Object.keys(read.body)) issues[key.slice(0, 100)] = ['Unknown field'];
			if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);
			return alone(c, id, () => cancel(c, id));
		}),
	);

	// A deliberate exception to the orders collection's read rule, which is for admins: a visitor reads their own
	// orders, matched by the id of their account (never an email or anything in the request), in this short form
	const getOrders = handles('/orders', async (c) => {
		const caller = c.get('principal' as never) as Caller;
		if (caller.type === 'anonymous') return c.json({ error: 'unauthorized' }, 401);
		// staff and keys read orders through /api/<orders>, by its rules
		if (caller.type !== 'visitor' || !caller.visitor?.id) return c.json({ error: 'forbidden' }, 403);
		const visitor = caller.visitor.id;
		const asked = Number(c.req.query('limit'));
		const size = Math.min(
			Math.max(Number.isInteger(asked) ? asked : orderLimits.list.default, 1),
			orderLimits.list.max,
		);
		const after = c.req.query('after');
		let from: [string, string] | null = null;
		if (after !== undefined) {
			try {
				const decoded = JSON.parse(Buffer.from(after, 'base64url').toString('utf8'));
				if (Array.isArray(decoded) && decoded.length === 2 && decoded.every((v) => typeof v === 'string'))
					from = decoded as [string, string];
			} catch {
				// said below
			}
			if (!from) return c.json({ error: 'invalid', issues: { after: ['Not a cursor this server made'] } }, 400);
		}
		const rows = listOf.all(
			orders.slug,
			siteOf(c),
			visitor,
			visitor,
			from?.[0] ?? null,
			from?.[0] ?? null,
			from?.[0] ?? null,
			from?.[1] ?? null,
			size + 1,
		) as { id: string; published: string; created_at: string }[];
		const shown = rows.slice(0, size);
		const docs = [];
		for (const row of shown) {
			const doc: Doc = { ...(JSON.parse(row.published) as Doc), id: row.id, createdAt: row.created_at };
			// a field an owner ruled out for visitors stays out of this list too. The files of what they bought are
			// theirs whatever the products' own rules say: the purchase decides
			docs.push({
				...forVisitor(doc, await visible(c, doc), row.id, row.created_at),
				...(downloads ? { downloads: downloads(row.id) } : {}),
			});
		}
		const last = shown.at(-1);
		const next =
			rows.length > size && last ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url') : null;
		return c.json({ docs, next });
	});

	routes.post('/orders/:id/refund', postOrdersIdRefund);
	routes.post('/orders/:id/cancel', postOrdersIdCancel);
	routes.get('/orders', getOrders);
	const handlers = { postOrdersIdRefund, postOrdersIdCancel, getOrders };

	return { routes, handlers };
}

export const SHOP_ORDERS = createToken<ReturnType<typeof createShopOrders>>('shop_orders');

@Controller('api/shop')
@UseGuards(allow('caller'))
export class ShopOrdersController {
	private handlers = inject(SHOP_ORDERS).handlers;

	@Post('orders/:id/refund')
	postOrdersIdRefund(_: unknown, c: Context) {
		return this.handlers.postOrdersIdRefund(c);
	}

	@Post('orders/:id/cancel')
	postOrdersIdCancel(_: unknown, c: Context) {
		return this.handlers.postOrdersIdCancel(c);
	}

	@Get('orders')
	getOrders(_: unknown, c: Context) {
		return this.handlers.getOrders(c);
	}
}
