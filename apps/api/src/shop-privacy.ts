// What the shop keeps about a signed-in visitor, for their privacy requests (see docs/guide/shop.md, "Privacy"):
// their orders and checkouts go into the data export, deleting the account cuts the link from them (the orders stay:
// the owner must keep their records), and a completed checkout loses its email, address and visitor link after a while.
import type { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';
import type { Collection } from '@brace-cms/schema';
import { batchSize, inBatches } from './db.ts';
import { forVisitor } from './shop-orders.ts';
import type { ShopEntries } from './shop-webhook.ts';

type Doc = Record<string, unknown>;

export const privacyLimits = {
	/** How long a completed checkout keeps its email, address and visitor link. Its ids and totals stay for refunds. */
	keepCheckoutDays: 90,
	/** Writes of one order tried again when it changed meanwhile, such as by Stripe's webhook. */
	tries: 3,
	checkEveryMs: 3_600_000,
};

const isObject = (value: unknown): value is Doc => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (value: unknown, key: string): unknown =>
	isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;

/** What the visitors code calls: the shop's part of an export and of a deletion. */
export type ShopData = {
	/** Their orders and checkouts, as the visitor may read them, for the export. */
	export: (c: Context, visitor: string) => Promise<{ orders: Doc[]; checkouts: Doc[] }>;
	/** Cuts the link from the visitor's orders and checkouts to their account; the orders themselves stay. */
	release: (visitor: string) => Promise<void>;
};

export function createShopPrivacy(
	db: DatabaseSync,
	{
		orders,
		entries,
		now,
		visible,
	}: {
		orders: Collection;
		entries: ShopEntries;
		now: () => number;
		/** The order without the fields the caller may not read, by the orders collection's field rules. */
		visible: (c: Context, doc: Doc) => Promise<Doc>;
	},
) {
	const orderFields = new Set(orders.fields.map((f) => f.name));
	// the export reads the order's record (the published copy, else the draft), so that copy must name the visitor: a
	// draft an admin saved with another visitor's id gives that visitor nothing
	const exportedOf = db.prepare(
		`SELECT id, data, published, created_at FROM entries
		 WHERE collection = ? AND json_extract(coalesce(published, data), '$.visitor') = ?
		 ORDER BY created_at, id`,
	);
	// deleting the account takes the visitor's id out of every copy that has it
	const ordersOf = db.prepare(
		`SELECT id, data, published, created_at FROM entries
		 WHERE collection = ? AND (json_extract(data, '$.visitor') = ? OR json_extract(published, '$.visitor') = ?)
		 ORDER BY created_at, id`,
	);
	const checkoutsOf = db.prepare(
		`SELECT status, email, ip, lines, total, currency, created_at, completed_at FROM checkouts
		 WHERE visitor_id = ? ORDER BY created_at, id`,
	);
	const unlink = db.prepare('UPDATE checkouts SET visitor_id = NULL WHERE visitor_id = ?');
	const blank = db.prepare(
		`UPDATE checkouts SET email = NULL, ip = NULL, visitor_id = NULL
		 WHERE id IN (
		   SELECT id FROM checkouts
		   WHERE status = 'completed' AND coalesce(completed_at, created_at) < ?
		     AND (email IS NOT NULL OR ip IS NOT NULL OR visitor_id IS NOT NULL)
		   LIMIT ?)`,
	);

	/** A checkout's lines as the visitor bought them: no product or variant ids. */
	const linesOf = (text: string) => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = undefined;
		}
		return (Array.isArray(parsed) ? parsed.filter(isObject) : []).map((line) => ({
			title: own(line, 'title') ?? null,
			sku: own(line, 'sku') ?? null,
			variant: own(line, 'variant') ?? null,
			quantity: own(line, 'quantity') ?? null,
			unit: own(line, 'unit') ?? null,
			total: own(line, 'total') ?? null,
		}));
	};

	const exportFor: ShopData['export'] = async (c, visitor) => {
		const out: Doc[] = [];
		for (const row of exportedOf.all(orders.slug, visitor) as {
			id: string;
			data: string;
			published: string | null;
			created_at: string;
		}[]) {
			// the copy that is the order's record and names the visitor: the published one the webhook made, else the draft
			const doc: Doc = { ...(JSON.parse(row.published ?? row.data) as Doc), id: row.id, createdAt: row.created_at };
			// a field an owner ruled out for the reader stays out, as in the visitor's order list
			const shown = await visible(c, doc);
			const order = forVisitor(doc, shown, row.id, row.created_at);
			// the visitor's own data, which the order list leaves out; never the note, the checkout or the payment
			for (const name of ['email', 'name', 'shippingAddress'])
				if (Object.hasOwn(shown, name)) order[name] = shown[name];
			out.push(order);
		}
		const checkouts: Doc[] = [];
		for (const row of checkoutsOf.all(visitor) as {
			status: string;
			email: string | null;
			ip: string | null;
			lines: string;
			total: number;
			created_at: string;
			completed_at: string | null;
			currency: string;
		}[]) {
			const total = { amount: row.total, currency: row.currency };
			const lines = linesOf(row.lines);
			// what a checkout holds is what an order will: a field the owner ruled out for the reader stays out here too
			const shown = await visible(c, { email: row.email, lines, total });
			const kept = (name: string) => !orderFields.has(name) || Object.hasOwn(shown, name);
			checkouts.push({
				status: row.status,
				...(kept('email') ? { email: row.email } : {}),
				// kept only while the checkout is open
				ip: row.ip,
				...(kept('lines') ? { lines } : {}),
				...(kept('total') ? { total } : {}),
				createdAt: row.created_at,
				completedAt: row.completed_at,
			});
		}
		return { orders: out, checkouts };
	};

	/** Takes the visitor's id out of one order, in both copies, through the write path. Whether it was written. */
	const clearOrder = async (id: string, visitor: string) => {
		for (let attempt = 1; ; attempt++) {
			const entry = entries.get(orders.slug, id);
			if (!entry) return true;
			const draft = structuredClone(entry.draft);
			const live = entry.live === null ? null : structuredClone(entry.live);
			let changed = false;
			for (const doc of live ? [draft, live] : [draft]) {
				if (doc.visitor !== visitor) continue;
				delete doc.visitor;
				changed = true;
			}
			if (!changed) return true;
			const outcome = await entries.write(
				[{ kind: 'update', collection: orders, id, base: entry.revision, data: draft, ...(live ? { live } : {}) }],
				{ inCommit: () => {}, onUndo: () => {} },
			);
			if (outcome.ok || outcome.saved) return true;
			if (outcome.status === 409 && outcome.body.error === 'conflict' && attempt < privacyLimits.tries) continue;
			console.error(
				`brace-cms: order ${id} still names a deleted visitor, as it could not be written: ${JSON.stringify(outcome.body).slice(0, 300)}`,
			);
			return false;
		}
	};

	const release: ShopData['release'] = async (visitor) => {
		// first, so a payment that is confirmed while the orders are written makes an order without the link
		unlink.run(visitor);
		for (const row of ordersOf.all(orders.slug, visitor, visitor) as { id: string }[])
			await clearOrder(row.id, visitor);
		unlink.run(visitor);
	};

	/** Blanks what a completed checkout kept about the buyer, once it is older than the retention. */
	const prune = () => {
		const before = new Date(now() - privacyLimits.keepCheckoutDays * 86_400_000).toISOString();
		inBatches(db, () => Number(blank.run(before, batchSize).changes));
	};

	prune();
	const timer = setInterval(() => {
		if (db.isOpen) prune();
		else clearInterval(timer);
	}, privacyLimits.checkEveryMs);
	timer.unref();

	return { export: exportFor, release, prune };
}
