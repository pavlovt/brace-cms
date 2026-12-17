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
		db
			.prepare('SELECT id FROM entries WHERE collection = ? AND site IS ? ORDER BY sort_order, created_at, id')
			.all(row.collection, row.site) as {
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
	const parent = db.prepare(
		`SELECT json_extract(data, '$.parent') AS parent FROM entries WHERE collection = ? AND id = ?`,
	);
	const seen = new Set<string>();
	for (let next: string | null = id; next; ) {
		if (seen.has(next)) return next === id;
		seen.add(next);
		next = (parent.get(collection, next) as { parent: string | null } | undefined)?.parent ?? null;
	}
	return false;
}

/** The stored documents of some entries and of their ancestors, in one view each, as `loadTree` found them. */
export type TreeRows = { self: Map<string, string | null>; ancestors: Map<string, string | null> | null };

/**
 * Loads the entries `ids` in `view` and, in `ancestorView`, their parents and theirs: one query for the
 * entries and one for each level of parents, however many entries there are. `none` loads no ancestors.
 */
export function loadTree(
	db: DatabaseSync,
	collection: Collection,
	ids: string[],
	view: 'draft' | 'published',
	ancestorView: 'draft' | 'published' | 'none' = view,
): TreeRows {
	const load = (column: 'data' | 'published', wanted: string[], into: Map<string, string | null>) => {
		for (let at = 0; at < wanted.length; at += 500) {
			const chunk = wanted.slice(at, at + 500);
			const rows = db
				.prepare(
					`SELECT id, ${column} AS data FROM entries WHERE collection = ? AND id IN (SELECT value FROM json_each(?))`,
				)
				.all(collection.slug, JSON.stringify(chunk)) as { id: string; data: string | null }[];
			for (const id of chunk) into.set(id, null);
			for (const row of rows) into.set(row.id, row.data);
		}
	};
	const parentOf = (data: string | null | undefined) => {
		const parent = data ? (JSON.parse(data) as Record<string, unknown>).parent : null;
		return typeof parent === 'string' ? parent : null;
	};
	const self = new Map<string, string | null>();
	load(view === 'draft' ? 'data' : 'published', [...new Set(ids)], self);
	if (ancestorView === 'none') return { self, ancestors: null };
	const ancestors = ancestorView === view ? self : new Map<string, string | null>();
	const column = ancestorView === 'draft' ? 'data' : 'published';
	let level = [...self.values()].map(parentOf);
	while (true) {
		const wanted = [...new Set(level.filter((id): id is string => id !== null && !ancestors.has(id)))];
		if (!wanted.length) break;
		load(column, wanted, ancestors);
		level = wanted.map((id) => parentOf(ancestors.get(id)));
	}
	return { self, ancestors };
}

/**
 * `/about/team`: the slugs of the entry's parents and its own, in one locale, from rows `loadTree` loaded.
 * Null when a parent isn't there in that view (such as an unpublished one) or has no slug.
 */
export function pathIn(rows: TreeRows, collection: Collection, id: string, locales: (string | null)[]): string | null {
	const slugField = collection.fields.find((f) => f.type === 'slug')!;
	const segments: string[] = [];
	const seen = new Set<string>();
	for (let next: string | null = id; next; ) {
		const isSelf = next === id;
		if (!isSelf && !rows.ancestors) return null;
		const data = (isSelf ? rows.self : rows.ancestors!).get(next);
		if (!data || seen.has(next)) return null;
		seen.add(next);
		const doc = JSON.parse(data) as Record<string, unknown>;
		const value = doc[slugField.name];
		// the first of the locales that has a slug
		const slug = slugField.localized
			? locales.map((code) => (value as Record<string, unknown> | undefined)?.[code!]).find((v) => v)
			: value;
		if (typeof slug !== 'string' || !slug) return null;
		segments.unshift(slug);
		next = typeof doc.parent === 'string' ? doc.parent : null;
	}
	return `/${segments.join('/')}`;
}

/** The path of one entry: `pathIn` over the rows `loadTree` finds for it. */
export function treePath(
	db: DatabaseSync,
	collection: Collection,
	id: string,
	view: 'draft' | 'published',
	locales: (string | null)[],
	ancestorView: 'draft' | 'published' | 'none' = view,
): string | null {
	return pathIn(loadTree(db, collection, [id], view, ancestorView), collection, id, locales);
}
