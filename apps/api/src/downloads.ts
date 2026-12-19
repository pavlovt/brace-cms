// The shop's digital downloads: the files of a product (its `downloads` field, private files) are given to the
// orders that bought it, through links signed for one file and one order. The order is asked each time a link is
// opened, so a refund or a cancel takes the files back, and each file opens a limited number of times.
import type { DatabaseSync } from 'node:sqlite';
import { shopDownloadDefaults, type Collection, type ShopConfig } from '@brace-cms/schema';

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
/** A key of the object itself: `constructor` or `__proto__` in stored JSON are keys like any other. */
const own = (value: unknown, key: string): unknown =>
	isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;

/** The states in which an order gives its files: paid for, and not taken back. */
const giving = new Set<unknown>(['paid', 'fulfilled']);

export function createDownloads(
	db: DatabaseSync,
	{ shop, products, orders }: { shop: ShopConfig; products: Collection; orders: Collection },
) {
	const days = shop.downloads?.days ?? shopDownloadDefaults.days;
	const times = shop.downloads?.times ?? shopDownloadDefaults.times;
	const sells = products.fields.some((f) => f.name === 'downloads' && f.type === 'upload');
	const copies = db.prepare('SELECT data, published FROM entries WHERE collection = ? AND id = ?');
	type Copies = { data: string; published: string | null };
	const start = db.prepare('INSERT INTO downloads (order_id, media_id, count) VALUES (?, ?, 0) ON CONFLICT DO NOTHING');
	const take = db.prepare('UPDATE downloads SET count = count + 1 WHERE order_id = ? AND media_id = ? AND count < ?');
	const taken = db.prepare('SELECT count FROM downloads WHERE order_id = ? AND media_id = ?');

	/**
	 * The ids of the files an order gives now: those in `downloads` of the products of its lines, as the products
	 * are today (the published copy, or the draft of one that is no longer published). None unless every copy of
	 * the order is paid or fulfilled, so a refund or a cancel, saved or published, ends it.
	 */
	const filesOf = (order: string): string[] => {
		if (!sells) return [];
		const row = copies.get(orders.slug, order) as Copies | undefined;
		if (!row) return [];
		const docs = [row.data, row.published].filter((copy) => copy !== null).map((copy) => JSON.parse(copy) as unknown);
		if (!docs.every((doc) => giving.has(own(doc, 'state')))) return [];
		const lines = own(docs.at(-1), 'lines');
		const ids = new Set<string>();
		for (const line of Array.isArray(lines) ? lines : []) {
			const product = own(line, 'product');
			if (typeof product !== 'string') continue;
			const sold = copies.get(products.slug, product) as Copies | undefined;
			if (!sold) continue;
			const files = own(JSON.parse(sold.published ?? sold.data), 'downloads');
			for (const id of Array.isArray(files) ? files : []) if (typeof id === 'string') ids.add(id);
		}
		return [...ids];
	};

	/** How many more times the order may download the file. */
	const left = (order: string, mediaId: string) =>
		Math.max(0, times - ((taken.get(order, mediaId) as { count: number } | undefined)?.count ?? 0));

	return {
		/** Whether the products have files to download at all. */
		sells,
		days,
		times,
		filesOf,
		left,
		/**
		 * Whether a link made for an order opens the file now: `gone` when the order doesn't give it (any more),
		 * `used_up` when it was downloaded `times` times. With `count`, the download is counted.
		 */
		grant(order: string, mediaId: string, count: boolean): 'ok' | 'gone' | 'used_up' {
			if (!filesOf(order).includes(mediaId)) return 'gone';
			if (!count) return left(order, mediaId) > 0 ? 'ok' : 'used_up';
			start.run(order, mediaId);
			return Number(take.run(order, mediaId, times).changes) === 1 ? 'ok' : 'used_up';
		},
	};
}

export type Downloads = ReturnType<typeof createDownloads>;
