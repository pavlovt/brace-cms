// Manual order and trees: `orderable: true` and `tree: true` on a collection.
import type { DatabaseSync } from 'node:sqlite';
import type { Collection, Config } from '@brace-cms/schema';
import type { Row } from './db.ts';

/** Puts entries that have no place yet, such as imported ones, after the others, oldest first. */
export function syncOrder(db: DatabaseSync, config: Config) {
	for (const collection of config.collections) {
		if (!collection.orderable) continue;
		const rows = db
			.prepare('SELECT id, site FROM entries WHERE collection = ? AND sort_order IS NULL ORDER BY created_at, id')
			.all(collection.slug) as { id: string; site: string | null }[];
		for (const row of rows) placeLast(db, collection.slug, row.id, row.site);
	}
}

export function placeLast(db: DatabaseSync, collection: string, id: string, site: string | null) {
	db.prepare(
		`UPDATE entries SET sort_order = (SELECT coalesce(max(sort_order), 0) + 1 FROM entries WHERE collection = ? AND site IS ?)
		 WHERE collection = ? AND id = ?`,
	).run(collection, site, collection, id);
}

/**
 * Moves an entry next to another one, or to the start when `after` is null. All places of the site
 * are numbered again, which is cheap for the collections people order by hand.
 */
export function move(db: DatabaseSync, row: Row, to: { after: string | null } | { before: string }) {
	const ids = (
		db.prepare('SELECT id FROM entries WHERE collection = ? AND site IS ? ORDER BY sort_order, created_at, id').all(row.collection, row.site) as {
			id: string;
		}[]
	)
		.map((r) => r.id)
		.filter((id) => id !== row.id);
	const at = 'before' in to ? ids.indexOf(to.before) : to.after === null ? 0 : ids.indexOf(to.after) + 1;
	ids.splice(at, 0, row.id);
	const place = db.prepare('UPDATE entries SET sort_order = ? WHERE collection = ? AND id = ?');
	ids.forEach((id, i) => place.run(i + 1, row.collection, id));
}

/** Whether an entry's draft has itself among its parents. */
export function inCycle(db: DatabaseSync, collection: string, id: string) {
	const parent = db.prepare(`SELECT json_extract(data, '$.parent') AS parent FROM entries WHERE collection = ? AND id = ?`);
	const seen = new Set<string>();
	for (let next: string | null = id; next; ) {
		if (seen.has(next)) return next === id;
		seen.add(next);
		next = (parent.get(collection, next) as { parent: string | null } | undefined)?.parent ?? null;
	}
	return false;
}

/**
 * `/about/team`: the slugs of the entry's parents and its own, in one view and locale. Null when a
 * parent isn't there in that view (such as an unpublished one) or has no slug.
 */
export function treePath(
	db: DatabaseSync,
	collection: Collection,
	id: string,
	view: 'draft' | 'published',
	locales: (string | null)[],
	ancestorView: 'draft' | 'published' | 'none' = view,
): string | null {
	const slugField = collection.fields.find((f) => f.type === 'slug')!;
	const findSelf = db.prepare(`SELECT ${view === 'draft' ? 'data' : 'published'} AS data FROM entries WHERE collection = ? AND id = ?`);
	const findAncestor =
		ancestorView === 'none'
			? null
			: ancestorView === view
				? findSelf
				: db.prepare(`SELECT ${ancestorView === 'draft' ? 'data' : 'published'} AS data FROM entries WHERE collection = ? AND id = ?`);
	const segments: string[] = [];
	const seen = new Set<string>();
	for (let next: string | null = id; next; ) {
		const isSelf = next === id;
		if (!isSelf && !findAncestor) return null;
		const row = (isSelf ? findSelf : findAncestor!).get(collection.slug, next) as { data: string | null } | undefined;
		if (!row?.data || seen.has(next)) return null;
		seen.add(next);
		const data = JSON.parse(row.data) as Record<string, unknown>;
		const value = data[slugField.name];
		// the first of the locales that has a slug
		const slug = slugField.localized
			? locales.map((code) => (value as Record<string, unknown> | undefined)?.[code!]).find((v) => v)
			: value;
		if (typeof slug !== 'string' || !slug) return null;
		segments.unshift(slug);
		next = typeof data.parent === 'string' ? data.parent : null;
	}
	return `/${segments.join('/')}`;
}
