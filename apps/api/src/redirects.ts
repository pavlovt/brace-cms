// Redirects: the old paths of published entries, kept when they change, and ones made by hand.
// brace-cms doesn't serve the site, so the site reads them and answers with them itself.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { localeInfo, localize, siteInfo, type Collection, type Config, type Issues } from '@brace-cms/schema';
import type { Row } from './db.ts';
import { treePath } from './order.ts';

type RedirectRow = {
	id: string;
	site: string | null;
	locale: string | null;
	from_path: string;
	/** Null when the target is an entry, whose path is looked up each time. */
	to_path: string | null;
	collection: string | null;
	entry_id: string | null;
	status: 301 | 302;
	created_at: string;
};

export type Redirect = {
	id: string;
	from: string;
	to: string;
	status: 301 | 302;
	locale: string | null;
	/** Made when an entry's path changed. */
	auto: boolean;
	createdAt: string;
};

/** Where one entry was, in one locale. */
export type PathSnapshot = {
	collection: Collection;
	id: string;
	site: string | null;
	locale: string | null;
	path: string;
};

export const hasPaths = (collection: Collection) => !!(collection.path || collection.tree);

export function createRedirects(db: DatabaseSync, config: Config) {
	const loc = localeInfo(config);
	const sites = siteInfo(config);
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));
	const localesOf = (site: string | null): (string | null)[] =>
		loc ? (sites?.sites.find((s) => s.name === site)?.locales ?? loc.locales) : [null];
	const find = db.prepare('SELECT * FROM entries WHERE collection = ? AND id = ?');

	/** The path of an entry as published now; null when it isn't, or has none. */
	const pathOf = (collection: Collection, id: string, locale: string | null): string | null => {
		const row = find.get(collection.slug, id) as Row | undefined;
		if (!row?.published) return null;
		const codes = locale === null ? [null] : [locale, loc!.defaultLocale];
		const tree = collection.tree ? treePath(db, collection, id, 'published', codes) : null;
		if (!collection.path) return tree;
		let doc: Record<string, unknown> = { ...JSON.parse(row.published), id };
		if (locale !== null) doc = localize(collection, doc, locale, loc!.defaultLocale);
		try {
			return collection.path(collection.tree ? { ...doc, path: tree } : doc, { site: row.site, locale }) || null;
		} catch (e) {
			console.error(`brace-cms: the path of ${collection.slug}/${id} failed:`, e);
			return null;
		}
	};

	/** The entry and, in a tree, everything published under it, whose paths move with it. */
	const withDescendants = (collection: Collection, id: string): string[] => {
		if (!collection.tree) return [id];
		const rows = db
			.prepare(
				`WITH RECURSIVE down (id) AS (
					SELECT ? UNION
					SELECT entries.id FROM entries JOIN down ON json_extract(entries.published, '$.parent') = down.id
					WHERE entries.collection = ? AND entries.published IS NOT NULL
				) SELECT id FROM down`,
			)
			.all(id, collection.slug) as { id: string }[];
		return rows.map((r) => r.id);
	};

	/** The paths that publishing or unpublishing these entries could change, taken before the writes. */
	const snapshot = (entries: { collection: Collection; id: string }[]): PathSnapshot[] =>
		entries
			.filter((e) => hasPaths(e.collection))
			.flatMap(({ collection, id }) =>
				withDescendants(collection, id).flatMap((each) => {
					const row = find.get(collection.slug, each) as Row | undefined;
					if (!row) return [];
					return localesOf(row.site).flatMap((locale) => {
						const path = pathOf(collection, each, locale);
						return path ? [{ collection, id: each, site: row.site, locale, path }] : [];
					});
				}),
			);

	const dropAuto = db.prepare(
		'DELETE FROM redirects WHERE entry_id IS NOT NULL AND site IS ? AND locale IS ? AND from_path = ?',
	);
	const insert = db.prepare(
		`INSERT OR IGNORE INTO redirects (id, site, locale, from_path, to_path, collection, entry_id, status, created_by, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);

	/**
	 * After the writes: keeps each path that changed as a redirect to its entry, and drops the ones
	 * from a path that an entry now has. A redirect made by hand stays as it is.
	 */
	const record = (before: PathSnapshot[], entries: { collection: Collection; id: string }[]) => {
		for (const was of before) {
			const now = pathOf(was.collection, was.id, was.locale);
			if (!now || now === was.path) continue;
			dropAuto.run(was.site, was.locale, was.path);
			insert.run(
				randomUUID(),
				was.site,
				was.locale,
				was.path,
				null,
				was.collection.slug,
				was.id,
				301,
				null,
				new Date().toISOString(),
			);
		}
		for (const now of snapshot(entries)) dropAuto.run(now.site, now.locale, now.path);
	};

	/**
	 * The redirects of a site, with each target worked out. Those to an entry that isn't published,
	 * that the caller can't read, or that is back at the old path are left out.
	 */
	const list = (site: string | null, locale: string | null, readable: Set<string>): Redirect[] => {
		const rows = db
			.prepare('SELECT * FROM redirects WHERE (site IS NULL OR site IS ?) ORDER BY from_path, locale')
			.all(site) as unknown as RedirectRow[];
		return rows.flatMap((row) => {
			if (locale !== null && row.locale !== null && row.locale !== locale) return [];
			let to = row.to_path;
			if (row.entry_id !== null) {
				const collection = bySlug.get(row.collection!);
				to = collection && readable.has(collection.slug) ? pathOf(collection, row.entry_id, row.locale) : null;
			}
			if (!to || to === row.from_path) return [];
			return [
				{
					id: row.id,
					from: row.from_path,
					to,
					status: row.status,
					locale: row.locale,
					auto: row.entry_id !== null,
					createdAt: row.created_at,
				},
			];
		});
	};

	/** A path of this site: `/x`, but not `//host` or `/\host`, which browsers read as another site. */
	const isPath = (value: unknown): value is string =>
		typeof value === 'string' && /^\/(?![/\\])[^\s]*$/.test(value) && value.length <= 2000;

	const withoutFragment = (url: string) => url.split('#')[0];

	/**
	 * The path, of those that redirect, which a request for `url` would meet. A browser doesn't send the `#`
	 * part, and one from a path without a query takes it with any: a site matches on the path, unless the
	 * redirect names a query.
	 */
	const matched = (next: Map<string, string>, url: string): string | undefined => {
		const asked = withoutFragment(url);
		return [asked, asked.split('?')[0]].find((path) => next.has(path));
	};

	/** Adds one made by hand, refusing a second from the same path and any that would go in circles. */
	const add = (
		input: unknown,
		site: string | null,
		author: string | null,
	): { redirect: Redirect } | { issues: Issues } => {
		const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
		const { from, to, status = 301 } = body;
		const locale = body.locale || null;
		const issues: Issues = {};
		if (!isPath(from)) issues.from = ['Must be a path such as /old-page'];
		const external = typeof to === 'string' && /^https?:\/\//.test(to) && URL.canParse(to);
		if (!isPath(to) && !external) issues.to = ['Must be a path such as /new-page, or a web address'];
		if (status !== 301 && status !== 302) issues.status = ['Must be 301 or 302'];
		if (locale !== null && !localesOf(site).includes(locale as string)) issues.locale = ['Not a locale of this site'];
		if (Object.keys(issues).length) return { issues };

		const taken = db
			.prepare('SELECT 1 FROM redirects WHERE entry_id IS NULL AND site IS ? AND locale IS ? AND from_path = ?')
			.get(site, locale as string | null, from as string);
		if (taken) return { issues: { from: ['This path already has a redirect'] } };
		// followed in every locale the new one applies to
		for (const code of locale === null ? localesOf(site) : [locale as string]) {
			// one from a path with a `#` is never asked for, so it leads nowhere
			const next = new Map(
				list(site, code, new Set(bySlug.keys()))
					.filter((r) => !r.from.includes('#'))
					.map((r) => [r.from, r.to]),
			);
			next.set(withoutFragment(from as string), to as string);
			const seen = new Set<string>();
			for (let at = matched(next, from as string); at; at = matched(next, next.get(at)!)) {
				if (seen.has(at)) return { issues: { to: ['This would redirect in a circle'] } };
				seen.add(at);
			}
		}
		// the one made by hand takes the place of an automatic one
		dropAuto.run(site, locale as string | null, from as string);
		const id = randomUUID();
		const createdAt = new Date().toISOString();
		insert.run(
			id,
			site,
			locale as string | null,
			from as string,
			to as string,
			null,
			null,
			status as number,
			author,
			createdAt,
		);
		return {
			redirect: {
				id,
				from: from as string,
				to: to as string,
				status: status as 301 | 302,
				locale: locale as string | null,
				auto: false,
				createdAt,
			},
		};
	};

	const remove = (id: string, site: string | null) =>
		db.prepare('DELETE FROM redirects WHERE id = ? AND (site IS NULL OR site IS ?)').run(id, site).changes > 0;

	return { snapshot, record, list, add, remove };
}
