// The shop's Stripe webhook. `POST /api/shop/stripe` believes nothing before Stripe's signature over the raw body checks
// out. A paid Checkout Session then makes the order, once: one transaction writes the order, takes the stock from the
// products and claims the checkout; one whose payment takes days makes its checkout `processing` until then. A refunded
// charge raises the order's `refunded`. See docs/guide/shop.md, "Webhook".
import { allow, handles, chain } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Post } from 'hino';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { formatMoney, type Collection, type ShopConfig } from '@brace-cms/schema';
import { note } from './audit.ts';
import { transaction } from './db.ts';
import type { Message } from './email.ts';
import { checkoutLimits, type CheckoutLine } from './shop.ts';

export const webhookLimits = {
	/** Of a request; Stripe's events are a few KB. Refused before more is read. */
	bodyBytes: 512 * 1024,
	/** How far the signed time may be from the server's clock, either way. */
	toleranceSeconds: 300,
	/** Of the Stripe-Signature header, and the signatures in it. */
	headerLength: 1024,
	signatures: 8,
	/** Writes of one event tried again when a product changed meanwhile. */
	tries: 3,
	/**
	 * How long a refund that names a checkout whose order isn't made yet is answered 500, so that Stripe sends it again
	 * once the order is there: about as long as Stripe tries (three days), counted from the checkout.
	 */
	refundWaitMs: 3 * 86_400_000,
};

type Doc = Record<string, unknown>;

/** A copy of an entry as stored: the fields of its draft and of its live copy, which the shop's writes start from. */
export type EntryCopies = { draft: Doc; live: Doc | null; revision: number; site: string | null };
/** A write of the shop: an entry made and published, or new copies of one (`live` without publishing the draft). */
export type EntryWrite =
	| { kind: 'create'; collection: Collection; id: string; data: Doc; site: string | null }
	| { kind: 'update'; collection: Collection; id: string; base: number; data: Doc; live?: Doc; stock?: true };
export type WriteOutcome = { ok: true } | { ok: false; saved: boolean; status: number; body: Record<string, unknown> };
/** The entries, written through the server's own write path, so versions, hooks, webhooks and the cache follow. */
export type ShopEntries = {
	get: (collection: string, id: string) => EntryCopies | undefined;
	/** The data with row ids, checked as a request's would be: `issues` names what doesn't pass. */
	prepare: (collection: Collection, data: Doc) => Promise<{ data: Doc; issues: string[] }>;
	/**
	 * `inCommit` runs in the transaction of the writes, after them; `onUndo` when an after hook puts them back. `by`: the
	 * request of the person who made the change (an admin's refund), whose name the versions and hooks get; without
	 * it, the shop's.
	 */
	write: (
		list: EntryWrite[],
		transaction: { inCommit: () => void; onUndo: () => void },
		by?: Context,
	) => Promise<WriteOutcome>;
};

/**
 * What the webhook took of a line's stock, as the checkout's `taken` keeps it: how many from the product's draft and
 * from its live copy (null when it had none), where the line's stock is counted. Cancelling the order puts back this,
 * never more. A line whose product or variant was gone is in it with none taken, so cancelling can say so; a line
 * whose stock isn't counted is not in it.
 */
export type Taken = {
	product: string;
	title: string;
	variant?: string;
	variantId?: string;
	draft: number;
	live: number | null;
};

type CheckoutRow = {
	id: string;
	session: string | null;
	status: 'pending' | 'processing' | 'completed' | 'expired' | 'failed';
	site: string | null;
	email: string | null;
	visitor_id: string | null;
	lines: string;
	total: number;
	currency: string;
	payment_intent: string | null;
	order_id: string | null;
	created_at: string;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
/** A key of the object itself: `constructor` or `__proto__` in Stripe's JSON are keys like any other. */
const own = (value: unknown, key: string): unknown =>
	isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const whole = (value: unknown) =>
	Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
/** Stripe's id of an object of a kind (`cs`, `pi`), given as the id or as the object, expanded. */
const idOf = (value: unknown, prefix: string) => {
	const id = isObject(value) ? own(value, 'id') : value;
	return typeof id === 'string' && new RegExp(`^${prefix}_\\w{1,250}$`).test(id) ? id : undefined;
};
/** Text a customer typed, on one line: no control or format characters, which could start a header or turn the text. */
const clean = (value: unknown, max = 200) => {
	if (typeof value !== 'string') return undefined;
	const text = value
		.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
		.trim()
		.slice(0, max);
	return text || undefined;
};
/** An address mail may go to: nothing that could end a header or name a second recipient. */
const mailShape = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const mailbox = (value: unknown) =>
	typeof value === 'string' && value.length <= 254 && mailShape.test(value) ? value : undefined;

/** A line as the order's note names it: its title, and its variant in brackets. */
export const lineName = (line: Pick<CheckoutLine, 'title' | 'variant'>) =>
	`${clean(line.title, 500) ?? ''}${line.variant ? ` (${clean(line.variant)})` : ''}`;
/**
 * What the order's note says when the stock was not all taken, for the owner. Cancelling never reads them: it puts
 * back what the checkout's `taken` says.
 */
export const stockNote = {
	deleted: (line: Pick<CheckoutLine, 'title' | 'variant'>) => `Stock not taken: ${lineName(line)} has been deleted`,
	/** The variant's row is gone from the product (or its name is on two rows), so which one was sold can't be told. */
	variantGone: (line: Pick<CheckoutLine, 'title' | 'variant'>) =>
		`Stock not taken: ${lineName(line)}: the variant is gone`,
	/** Followed by how many were missing. */
	oversold: (line: Pick<CheckoutLine, 'title' | 'variant'>) => `Oversold: ${lineName(line)} short by `,
	refused: 'Stock not taken: the products could not be saved',
};

/**
 * Whether `header` (Stripe-Signature: `t=<unix seconds>,v1=<hex>[,v1=<hex>...]`) signs the body with the secret:
 * HMAC-SHA256 of `<t>.<body>`, compared in constant time, with `t` within the tolerance of the clock either way.
 */
export function verifySignature(
	raw: Uint8Array,
	header: string | undefined,
	secret: string | undefined,
	nowMs: number,
) {
	if (!secret || !header || header.length > webhookLimits.headerLength) return false;
	let t: string | undefined;
	const signatures: Buffer[] = [];
	for (const part of header.split(',')) {
		const at = part.indexOf('=');
		if (at < 1) continue;
		const key = part.slice(0, at).trim();
		const value = part.slice(at + 1).trim();
		if (key === 't') {
			if (t !== undefined || !/^\d{1,12}$/.test(value)) return false;
			t = value;
		} else if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) signatures.push(Buffer.from(value, 'hex'));
	}
	if (t === undefined || !signatures.length || signatures.length > webhookLimits.signatures) return false;
	if (Math.abs(Math.floor(nowMs / 1000) - Number(t)) > webhookLimits.toleranceSeconds) return false;
	const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
	let match = false;
	// every one is compared, so the time taken doesn't tell which
	for (const signature of signatures)
		if (signature.length === expected.length && timingSafeEqual(signature, expected)) match = true;
	return match;
}

/** Whether a Stripe key is a live one (true), a test one (false), or can't be told (null). */
export const keyMode = (key: string | undefined) =>
	key && /^(sk|rk)_live_/.test(key) ? true : key && /^(sk|rk)_test_/.test(key) ? false : null;

class Claimed extends Error {}

export function createShopWebhook(
	db: DatabaseSync,
	{
		shop,
		products,
		orders,
		secretKey,
		webhookSecret,
		now,
		entries,
		mail,
		downloads,
	}: {
		shop: ShopConfig;
		products: Collection;
		orders: Collection;
		/** The Stripe secret key, whose prefix says whether live or test events are expected. */
		secretKey: () => string | undefined;
		/** The webhook signing secret (`whsec_...`), read on each request. */
		webhookSecret: () => string | undefined;
		now: () => number;
		entries: ShopEntries;
		/** Sends an email when `email` is in the config, and does nothing otherwise. */
		mail: (message: Omit<Message, 'from'>, about: string) => void;
		/** The files a paid order gives its buyer, with full links for the confirmation; none without a public address. */
		downloads?: (order: string) => { filename: string; url: string; expiresAt: string | null }[];
	},
) {
	const iso = (ms: number) => new Date(ms).toISOString();
	const money = (amount: number, currency: string) => formatMoney({ amount, currency });
	const orderFields = new Set(orders.fields.map((f) => f.name));

	const bySession = db.prepare('SELECT * FROM checkouts WHERE session = ?');
	const byId = db.prepare('SELECT * FROM checkouts WHERE id = ?');
	const byIntent = db.prepare('SELECT * FROM checkouts WHERE payment_intent = ?');
	// a checkout that ended (expired, failed) is still claimed: the money was taken
	const claim = db.prepare(
		`UPDATE checkouts SET status = 'completed', ip = NULL, payment_intent = ?, order_id = ?, completed_at = ?,
		   charged = ?, taken = ?
		 WHERE id = ? AND status IN ('pending', 'processing', 'expired', 'failed')`,
	);
	// the server stopped between Stripe's answer and saving the session: the checkout is found by its own id
	const bindSession = db.prepare('UPDATE checkouts SET session = ? WHERE id = ? AND session IS NULL');
	// a bank debit on its way: its stock stays held, past the session's end, until it is paid or fails
	const toProcessing = db.prepare(
		`UPDATE checkouts SET status = 'processing', ip = NULL, expires_at = ? WHERE id = ? AND status IN ('pending', 'expired')`,
	);
	const holdUntil = db.prepare('UPDATE reservations SET expires_at = ? WHERE checkout_id = ?');
	const unclaim = db.prepare(
		`UPDATE checkouts SET status = ?, payment_intent = NULL, order_id = NULL, completed_at = NULL, charged = NULL,
		   taken = NULL
		 WHERE id = ? AND status = 'completed' AND order_id = ?`,
	);
	const heldBy = db.prepare('SELECT product, variant, quantity, expires_at FROM reservations WHERE checkout_id = ?');
	const hold = db.prepare(
		'INSERT OR IGNORE INTO reservations (checkout_id, product, variant, quantity, expires_at) VALUES (?, ?, ?, ?, ?)',
	);
	const release = db.prepare('DELETE FROM reservations WHERE checkout_id = ?');
	const expire = db.prepare(`UPDATE checkouts SET status = 'expired', ip = NULL WHERE id = ? AND status = 'pending'`);
	const failPayment = db.prepare(
		`UPDATE checkouts SET status = 'failed', ip = NULL WHERE id = ? AND status IN ('pending', 'processing', 'expired')`,
	);

	/**
	 * The checkout of a Stripe session: by the session, else, when the server stopped before saving it, by the id the
	 * session was opened with (`client_reference_id`, `metadata.checkout`), only for a checkout that has no session yet,
	 * which it then gets. The event is signed, and only this server knows the id.
	 */
	const checkoutOf = (sessionId: string, session: unknown) => {
		const row = bySession.get(sessionId) as CheckoutRow | undefined;
		if (row) return row;
		const named = own(session, 'client_reference_id') ?? own(own(session, 'metadata'), 'checkout');
		if (typeof named !== 'string') return undefined;
		const found = byId.get(named) as CheckoutRow | undefined;
		if (!found || found.session !== null) return undefined;
		if (bindSession.run(sessionId, found.id).changes !== 1) return undefined;
		return { ...found, session: sessionId };
	};

	/** The lines a checkout stored; it wrote them itself, but they are read as carefully as Stripe's. */
	const linesOf = (row: CheckoutRow): CheckoutLine[] => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(row.lines);
		} catch {
			return [];
		}
		return Array.isArray(parsed) ? (parsed.filter(isObject) as CheckoutLine[]) : [];
	};

	/**
	 * Takes `line.quantity` from the stock it is counted in, in one copy of a product: the variant's row when the line
	 * has one, else the product's. Never below 0; `short` says by how many it would have gone, `amount` how many it took.
	 */
	const take = (doc: Doc, line: CheckoutLine) => {
		let target: Doc = doc;
		if (line.variantId !== undefined) {
			const rows = Array.isArray(doc.variants) ? doc.variants.filter(isObject) : [];
			const byName = typeof line.variantId === 'string' && line.variantId.startsWith('name:');
			const found = byName
				? rows.filter((row) => row.name === line.variantId!.slice('name:'.length))
				: rows.filter((row) => row.id === line.variantId);
			// gone, or two rows of the name: which one was sold can't be told
			if (found.length !== 1) return { changed: false, short: 0, gone: true, amount: 0 };
			target = found[0];
		}
		const stock = own(target, 'stock');
		if (!Number.isSafeInteger(stock) || (stock as number) < 0)
			return { changed: false, short: 0, gone: false, amount: 0 };
		const left = (stock as number) - line.quantity;
		const after = Math.max(0, left);
		target.stock = after;
		return { changed: left !== stock, short: Math.max(0, -left), gone: false, amount: (stock as number) - after };
	};

	/**
	 * The writes that take a checkout's stock: per product, its draft and, when published, its live copy, each by what
	 * it holds. The live copy is what was sold, so it alone says whether the stock ran short. `taken`: what they take.
	 */
	const takeStock = (lines: CheckoutLine[]) => {
		const writes: EntryWrite[] = [];
		const notes: string[] = [];
		const taken: Taken[] = [];
		const record = (product: string, line: CheckoutLine, draft: number, live: number | null) =>
			taken.push({
				product,
				title: typeof line.title === 'string' ? line.title : product,
				...(typeof line.variant === 'string' && line.variant ? { variant: line.variant } : {}),
				...(typeof line.variantId === 'string' ? { variantId: line.variantId } : {}),
				draft,
				live,
			});
		const byProduct = new Map<string, CheckoutLine[]>();
		for (const line of lines) {
			if (typeof line.product !== 'string' || !Number.isSafeInteger(line.quantity) || line.quantity < 1) continue;
			byProduct.set(line.product, [...(byProduct.get(line.product) ?? []), line]);
		}
		for (const [id, sold] of byProduct) {
			const entry = entries.get(products.slug, id);
			if (!entry) {
				notes.push(stockNote.deleted(sold[0]));
				for (const line of sold) record(id, line, 0, null);
				continue;
			}
			const draft = structuredClone(entry.draft);
			const live = entry.live === null ? null : structuredClone(entry.live);
			let draftChanged = false;
			let liveChanged = false;
			for (const line of sold) {
				// the copy that was sold (the live one, else the draft) says whether the variant is still there; when
				// it isn't, neither copy is touched, and cancelling puts none back
				const sale = take(live ?? draft, line);
				if (sale.gone) {
					notes.push(stockNote.variantGone(line));
					record(id, line, 0, null);
					continue;
				}
				if (sale.short) notes.push(`${stockNote.oversold(line)}${sale.short}`);
				let fromDraft = sale.amount;
				if (!live) draftChanged ||= sale.changed;
				else {
					liveChanged ||= sale.changed;
					const other = take(draft, line);
					draftChanged = other.changed || draftChanged;
					fromDraft = other.amount;
				}
				const fromLive = live ? sale.amount : null;
				// a line whose stock isn't counted isn't in it
				if (fromDraft || fromLive) record(id, line, fromDraft, fromLive);
			}
			if (draftChanged || liveChanged)
				writes.push({
					kind: 'update',
					collection: products,
					id,
					base: entry.revision,
					data: draft,
					stock: true,
					...(liveChanged && live ? { live } : {}),
				});
		}
		return { writes, notes, taken };
	};

	/** The address the goods go to: what Stripe collected for shipping, in the shapes its API versions use. */
	const shippingOf = (session: Doc) => {
		const customer = own(session, 'customer_details');
		const source =
			own(own(session, 'collected_information'), 'shipping_details') ??
			own(session, 'shipping_details') ??
			(shop.shipping && isObject(own(customer, 'address'))
				? { name: own(customer, 'name'), address: own(customer, 'address') }
				: undefined);
		if (!isObject(source)) return undefined;
		const address: Doc = {};
		for (const key of ['line1', 'line2', 'city', 'postal_code', 'state', 'country']) {
			const value = clean(own(own(source, 'address'), key));
			if (value) address[key] = value;
		}
		const name = clean(own(source, 'name'));
		if (!name && !Object.keys(address).length) return undefined;
		return { ...(name ? { name } : {}), ...(Object.keys(address).length ? { address } : {}) };
	};

	/** The order a paid session makes, and what the owner should look at. */
	const orderOf = (row: CheckoutRow, session: Doc, paymentIntent: string | undefined) => {
		const notes: string[] = [];
		const lines = linesOf(row);
		if (!lines.length) notes.push('The checkout’s lines could not be read');
		const sessionCurrency = typeof session.currency === 'string' ? session.currency.toUpperCase() : undefined;
		const currency = sessionCurrency && /^[A-Z]{3}$/.test(sessionCurrency) ? sessionCurrency : shop.currency;
		const subtotal = whole(own(session, 'amount_subtotal'));
		const charged = whole(own(session, 'amount_total'));
		const details = own(session, 'total_details');
		const tax = whole(own(details, 'amount_tax'));
		const shipping = whole(own(details, 'amount_shipping'));
		const discount = whole(own(details, 'amount_discount'));
		if (sessionCurrency !== shop.currency || row.currency !== shop.currency || subtotal !== row.total) {
			const theirs = subtotal === undefined ? 'missing' : money(subtotal, currency);
			notes.push(
				`Amount mismatch: the checkout came to ${money(row.total, row.currency)}, Stripe’s subtotal is ${theirs}`,
			);
		}
		if (charged === undefined) notes.push('Stripe gave no total; the checkout’s is shown');
		if (discount) notes.push(`Stripe took off a discount of ${money(discount, currency)}`);
		const customer = own(session, 'customer_details');
		const email = mailbox(own(customer, 'email')) ?? mailbox(row.email);
		if (!email) notes.push('Stripe gave no email address that can be used');
		const shippingAddress = shippingOf(session);
		const name = clean(own(customer, 'name')) ?? clean(own(shippingAddress, 'name'));
		const data: Doc = {
			state: 'paid',
			checkout: row.session,
			...(paymentIntent ? { paymentIntent } : {}),
			...(email ? { email } : {}),
			...(name ? { name } : {}),
			...(row.visitor_id ? { visitor: row.visitor_id } : {}),
			...(shippingAddress ? { shippingAddress } : {}),
			lines: lines.map(({ variantId, ...line }) => line),
			total: { amount: charged ?? row.total, currency },
			...(tax ? { tax: { amount: tax, currency } } : {}),
			...(shipping ? { shippingCost: { amount: shipping, currency } } : {}),
			refunded: { amount: 0, currency },
		};
		return { data, notes, lines, email, name };
	};

	/** Only the fields the orders collection has, with the note when there is one. */
	const fitted = (data: Doc, notes: string[]) => {
		const out: Doc = {};
		for (const [key, value] of Object.entries(data)) if (orderFields.has(key)) out[key] = value;
		if (notes.length && orderFields.has('note')) out.note = notes.join('\n');
		return out;
	};

	/**
	 * Writes the order, takes the stock and claims the checkout, in one transaction: a delivery that comes again, or
	 * at the same time, finds the checkout claimed and makes nothing. When the stock can't be written (a product's
	 * hook refuses it), the order is still made, with that in its note: the money was taken.
	 */
	const placeOrder = async (row: CheckoutRow, session: Doc) => {
		const paymentIntent = idOf(own(session, 'payment_intent'), 'pi');
		const built = orderOf(row, session, paymentIntent);
		const id = randomUUID();
		let stockRefused: string | null = null;
		// what was charged, which a refund through the admin can't go past whatever the order says later
		const charged = whole(own(built.data.total, 'amount')) ?? null;
		for (let attempt = 1; ; attempt++) {
			const stock =
				stockRefused === null ? takeStock(built.lines) : { writes: [], notes: [stockRefused], taken: [] as Taken[] };
			const notes = [...built.notes, ...stock.notes];
			let prepared = await entries.prepare(orders, fitted(built.data, notes));
			if (prepared.issues.length) {
				notes.push(`Saved without passing the orders collection’s checks: ${prepared.issues.join(', ')}`);
				prepared = { data: { ...prepared.data, ...fitted({}, notes) }, issues: prepared.issues };
			}
			let held: { product: string; variant: string; quantity: number; expires_at: string }[] = [];
			let outcome: WriteOutcome;
			try {
				outcome = await entries.write(
					[{ kind: 'create', collection: orders, id, data: prepared.data, site: row.site }, ...stock.writes],
					{
						inCommit: () => {
							held = heldBy.all(row.id) as typeof held;
							// the stock taken is kept with the checkout, in the transaction that takes it: cancelling the order
							// puts back exactly this, whatever the order's note says later
							const claimed = claim.run(
								paymentIntent ?? null,
								id,
								iso(now()),
								charged,
								JSON.stringify(stock.taken),
								row.id,
							);
							if (claimed.changes !== 1) throw new Claimed();
							release.run(row.id);
						},
						onUndo: () => {
							unclaim.run(row.status, row.id, id);
							for (const h of held) hold.run(row.id, h.product, h.variant, h.quantity, h.expires_at);
						},
					},
				);
			} catch (e) {
				if (e instanceof Claimed) return null;
				throw e;
			}
			if (outcome.ok || outcome.saved) return { id, data: prepared.data, notes, built };
			if ((byId.get(row.id) as CheckoutRow | undefined)?.status === 'completed') return null;
			const words = JSON.stringify(outcome.body).slice(0, 300);
			if (outcome.status === 400 && isObject(outcome.body.issues) && Object.hasOwn(outcome.body.issues, 'checkout')) {
				console.error(`brace-cms: an order of Stripe session ${row.session} exists already, but not from its checkout`);
				return null;
			}
			// a product changed while the hooks ran: once more, from what it is now
			if (outcome.status === 409 && outcome.body.error === 'conflict' && attempt < webhookLimits.tries) continue;
			// a product's hook or checks refused: the order is made without the stock rather than not at all. Never for a
			// product that kept changing (a conflict, all tries spent): the stock is there to take, so Stripe tries again
			if (
				stockRefused === null &&
				stock.writes.length &&
				outcome.body.collection === products.slug &&
				outcome.body.error !== 'conflict'
			) {
				console.error(
					`brace-cms: the stock of checkout ${row.id} could not be taken, the order is made without: ${words}`,
				);
				stockRefused = `${stockNote.refused} (${String(outcome.body.error ?? outcome.status)})`;
				continue;
			}
			// Stripe tries again, for days; the owner sees it fail in Stripe's dashboard and in the log
			throw new Error(`the order of checkout ${row.id} could not be saved: ${words}`);
		}
	};

	/** The confirmation to the customer and the notice to the owner. Sending happens later, and never fails this. */
	const sendMails = (order: NonNullable<Awaited<ReturnType<typeof placeOrder>>>) => {
		const { data, notes, built } = order;
		const total = isObject(data.total) ? (data.total as { amount: number; currency: string }) : undefined;
		const amount = (value: unknown) =>
			isObject(value) && whole(value.amount) !== undefined && typeof value.currency === 'string'
				? money(value.amount as number, value.currency)
				: '';
		const summary = [
			...built.lines.map((line) => `${line.quantity} × ${lineName(line)}: ${amount(line.total)}`),
			...(built.data.shippingCost ? [`Shipping: ${amount(built.data.shippingCost)}`] : []),
			...(built.data.tax ? [`Tax: ${amount(built.data.tax)}`] : []),
			`Total: ${amount(built.data.total)}`,
		].join('\n');
		// nothing the customer typed goes into it, so the shop's mail can't carry a stranger's words to anyone
		if (shop.confirmation !== false && built.email) {
			const files = downloads?.(order.id) ?? [];
			const until = files[0]?.expiresAt?.slice(0, 10);
			const links = files.length
				? `\n\nYour downloads${until ? ` (the links work until ${until})` : ''}:\n${files.map((file) => `${file.filename}: ${file.url}`).join('\n')}`
				: '';
			mail(
				{
					to: [built.email],
					subject: 'Your order',
					text: `Thank you for your order.\n\n${summary}${links}\n\nOrder ${order.id}\n`,
				},
				'shop',
			);
		}
		if (shop.notify?.length) {
			const address = isObject(built.data.shippingAddress) ? built.data.shippingAddress : undefined;
			const where = address
				? [own(address, 'name'), ...Object.values(isObject(address.address) ? address.address : {})].filter(Boolean)
				: [];
			const text = [
				`A new order was paid.\n\nOrder: ${order.id}`,
				`Email: ${built.email ?? '(none)'}`,
				...(built.name ? [`Name: ${built.name}`] : []),
				...(where.length ? [`Ship to: ${where.join(', ')}`] : []),
				`\n${summary}`,
				...(notes.length ? [`\nNeeds a look:\n${notes.map((n) => `- ${n}`).join('\n')}`] : []),
			].join('\n');
			mail(
				{
					to: shop.notify,
					subject: `New order: ${total ? money(total.amount, total.currency) : ''}`,
					text: `${text}\n`,
					...(built.email ? { replyTo: built.email } : {}),
				},
				'shop',
			);
		}
	};

	type Answer = { action: string; details: Record<string, unknown>; collection?: string; entryId?: string };
	const ignored = (type: string, outcome: string): Answer => ({
		action: 'shop.stripe_event',
		details: { type: type.slice(0, 100), outcome },
	});

	/** `checkout.session.completed` and `.async_payment_succeeded`: the order, once the payment is in. */
	const paid = async (type: string, session: unknown): Promise<Answer> => {
		const sessionId = idOf(own(session, 'id'), 'cs');
		if (!sessionId || !isObject(session)) return ignored(type, 'unreadable');
		const payment = own(session, 'payment_status');
		const row = checkoutOf(sessionId, session);
		// another integration's session on the same Stripe account
		if (!row) return ignored(type, 'unknown_session');
		const reference = own(session, 'client_reference_id');
		if (reference !== undefined && reference !== null && reference !== row.id) {
			console.error(`brace-cms: Stripe session ${sessionId} names another checkout than the one it was opened for`);
			return ignored(type, 'mismatch');
		}
		if (row.status === 'completed') return ignored(type, 'duplicate');
		if (payment !== 'paid' && payment !== 'no_payment_required') {
			// a payment that takes days (a bank debit) is `unpaid` until async_payment_succeeded: its checkout is
			// `processing`, and holds its stock until then, or async_payment_failed, or the end of processingMs
			if (type !== 'checkout.session.completed' || payment !== 'unpaid') return ignored(type, 'not_paid_yet');
			const until = iso(now() + checkoutLimits.processingMs);
			const changed = transaction(db, () => {
				const done = Number(toProcessing.run(until, row.id).changes);
				if (done) holdUntil.run(until, row.id);
				return done;
			});
			if (!changed) return ignored(type, row.status);
			return {
				action: 'shop.checkout_processing',
				collection: 'shop',
				entryId: row.id,
				details: { session: sessionId },
			};
		}
		const order = await placeOrder(row, session);
		if (!order) return ignored(type, 'duplicate');
		if (order.notes.length)
			console.error(
				`brace-cms: order ${order.id} of checkout ${row.id} needs a look: ${order.notes.join('; ').slice(0, 1000)}`,
			);
		sendMails(order);
		const total = order.built.data.total as { amount: number; currency: string };
		return {
			action: 'shop.order',
			collection: orders.slug,
			entryId: order.id,
			details: { checkout: row.id, session: sessionId, order: order.id, total: total.amount, currency: total.currency },
		};
	};

	/** `checkout.session.expired` and `.async_payment_failed`: no order, and the stock held is free at once. */
	const ended = (type: string, session: unknown, to: 'expired' | 'failed'): Answer => {
		const sessionId = idOf(own(session, 'id'), 'cs');
		if (!sessionId) return ignored(type, 'unreadable');
		const row = checkoutOf(sessionId, session);
		if (!row) return ignored(type, 'unknown_session');
		const changed = transaction(db, () => {
			const done = Number((to === 'expired' ? expire : failPayment).run(row.id).changes);
			if (done) release.run(row.id);
			return done;
		});
		if (!changed) return ignored(type, row.status);
		return { action: `shop.checkout_${to}`, collection: 'shop', entryId: row.id, details: { session: sessionId } };
	};

	/**
	 * `charge.refunded`: the order's `refunded` becomes what Stripe has given back, only ever up and never above the
	 * order's total, and its state `refunded` when that is all of it. Refunds are made in Stripe, or by an admin through
	 * `POST /api/shop/orders/:id/refund` (shop-orders.ts), which records its own the same way: neither counts one twice.
	 */
	const refunded = async (type: string, charge: unknown): Promise<Answer> => {
		const paymentIntent = idOf(own(charge, 'payment_intent'), 'pi');
		const back = whole(own(charge, 'amount_refunded'));
		const currency = own(charge, 'currency');
		if (!paymentIntent || back === undefined || typeof currency !== 'string') return ignored(type, 'unreadable');
		let row = byIntent.get(paymentIntent) as CheckoutRow | undefined;
		if (!row) {
			// a checkout whose session gave no payment intent, named in the payment's metadata
			const named = own(own(charge, 'metadata'), 'checkout');
			const found = typeof named === 'string' ? (byId.get(named) as CheckoutRow | undefined) : undefined;
			if (found?.status === 'completed' && found.payment_intent === null) row = found;
			// its order isn't made yet (the paid event still fails, and Stripe tries it again): this one is tried again
			// too, or the order would be made with nothing refunded. Not past Stripe's days of trying
			else if (
				found &&
				found.status !== 'completed' &&
				Date.parse(found.created_at) > now() - webhookLimits.refundWaitMs
			)
				throw new Error(
					`a refund came for checkout ${found.id}, whose order is not made yet; Stripe will send it again`,
				);
		}
		if (!row?.order_id || row.status !== 'completed') return ignored(type, 'unknown_payment');
		const orderId = row.order_id;
		const raise = (doc: Doc) => {
			const total = own(doc, 'total');
			const cap = whole(own(total, 'amount'));
			const unit = own(total, 'currency');
			if (cap === undefined || typeof unit !== 'string' || unit !== currency.toUpperCase()) return undefined;
			const amount = Math.min(back, cap);
			if (amount <= (whole(own(own(doc, 'refunded'), 'amount')) ?? 0)) return undefined;
			doc.refunded = { amount, currency: unit };
			const all = amount >= cap;
			// a cancelled order stays cancelled
			if (all && (doc.state === 'paid' || doc.state === 'fulfilled')) doc.state = 'refunded';
			return { amount, currency: unit, all };
		};
		for (let attempt = 1; ; attempt++) {
			const entry = entries.get(orders.slug, orderId);
			if (!entry) {
				console.warn(`brace-cms: a refund came for order ${orderId}, which has been deleted`);
				return ignored(type, 'order_deleted');
			}
			const draft = structuredClone(entry.draft);
			const live = entry.live === null ? null : structuredClone(entry.live);
			const fromDraft = raise(draft);
			const fromLive = live ? raise(live) : undefined;
			const result = fromLive ?? fromDraft;
			if (!result) return ignored(type, 'no_change');
			const outcome = await entries.write(
				[
					{
						kind: 'update',
						collection: orders,
						id: orderId,
						base: entry.revision,
						data: draft,
						...(fromLive && live ? { live } : {}),
					},
				],
				{ inCommit: () => {}, onUndo: () => {} },
			);
			if (outcome.ok || outcome.saved)
				return {
					action: 'shop.refund',
					collection: orders.slug,
					entryId: orderId,
					details: {
						checkout: row.id,
						order: orderId,
						refunded: result.amount,
						currency: result.currency,
						all: result.all,
					},
				};
			if (outcome.status === 409 && outcome.body.error === 'conflict' && attempt < webhookLimits.tries) continue;
			throw new Error(
				`the refund of order ${orderId} could not be saved: ${JSON.stringify(outcome.body).slice(0, 300)}`,
			);
		}
	};

	let warnedMode = false;
	const routes = new Hono();
	const postStripe = chain(
		bodyLimit({ maxSize: webhookLimits.bodyBytes, onError: (c) => c.json({ error: 'too_large' }, 413) }),
		handles('/stripe', async (c: Context) => {
			// the bytes as Stripe signed them, read once; nothing of them is looked at before the signature checks out
			const raw = new Uint8Array(await c.req.arrayBuffer());
			if (!verifySignature(raw, c.req.header('stripe-signature'), webhookSecret(), now()))
				return c.json({ error: 'invalid_signature' }, 400);
			let event: unknown;
			try {
				event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
			} catch {
				return c.json({ error: 'invalid_json' }, 400);
			}
			const type = own(event, 'type');
			if (typeof type !== 'string' || !type || type.length > 200) return c.json({ error: 'invalid_event' }, 400);
			// a test event never makes a live order, nor the other way round
			const mode = keyMode(secretKey());
			if (mode === null && !warnedMode) {
				warnedMode = true;
				console.error('brace-cms: the Stripe secret key is neither a live nor a test key, so no event is taken');
			}
			const object = own(own(event, 'data'), 'object');
			if (
				mode === null ||
				own(event, 'livemode') !== mode ||
				(isObject(object) && Object.hasOwn(object, 'livemode') && object.livemode !== mode)
			)
				return c.json({ error: 'livemode_mismatch' }, 400);

			let answer: Answer;
			switch (type) {
				case 'checkout.session.completed':
				case 'checkout.session.async_payment_succeeded':
					answer = await paid(type, object);
					break;
				case 'checkout.session.async_payment_failed':
					answer = ended(type, object, 'failed');
					break;
				case 'checkout.session.expired':
					answer = ended(type, object, 'expired');
					break;
				case 'charge.refunded':
					answer = await refunded(type, object);
					break;
				default:
					// 200, so Stripe doesn't send it again
					answer = ignored(type, 'not_handled');
			}
			const eventId = own(event, 'id');
			note(c, {
				action: answer.action,
				collection: answer.collection ?? 'shop',
				entryId: answer.entryId ?? null,
				details: { ...answer.details, ...(typeof eventId === 'string' ? { event: eventId.slice(0, 100) } : {}) },
				actor: 'Stripe',
			});
			return c.json({ received: true });
		}),
	);

	routes.post('/stripe', postStripe);
	const handlers = { postStripe };

	return { routes, handlers };
}

export const SHOP_WEBHOOK = createToken<ReturnType<typeof createShopWebhook>>('shop_webhook');

@Controller('api/shop')
@UseGuards(allow('caller'))
export class ShopWebhookController {
	private handlers = inject(SHOP_WEBHOOK).handlers;

	@Post('stripe')
	postStripe(_: unknown, c: Context) {
		return this.handlers.postStripe(c);
	}
}
