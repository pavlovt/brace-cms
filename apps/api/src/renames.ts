// A field renamed in the config (`renamedFrom`): its stored values move with `brace-cms rename`.
import type { DatabaseSync } from 'node:sqlite';
import type { Config } from '@brace-cms/schema';
import { markEntriesChanged } from './db.ts';

export type Rename = { collection: string; from: string; to: string; entries: number; versions: number };

/** The renames of the config whose old name is still stored. */
export function pendingRenames(db: DatabaseSync, config: Config): Rename[] {
	return config.collections.flatMap((collection) =>
		collection.fields.flatMap((field) => {
			const from = field.renamedFrom;
			if (!from) return [];
			// both names are checked by defineConfig, so they are safe inside a JSON path
			const path = `$.${from}`;
			// a null under the old name is no value: there is nothing to move, and no reason to stop the server
			const holds = (column: string) => `coalesce(json_type(${column}, '${path}'), 'null') <> 'null'`;
			const count = (sql: string) => (db.prepare(sql).get(collection.slug) as { n: number }).n;
			// those in the trash too, so a restore finds them under the new name
			const entries = ['entries', 'trash'].reduce(
				(n, table) =>
					n +
					count(
						`SELECT count(*) AS n FROM ${table} WHERE collection = ? AND (${holds('data')} OR ${holds('published')})`,
					),
				0,
			);
			const versions = count(`SELECT count(*) AS n FROM versions WHERE collection = ? AND ${holds('data')}`);
			return entries || versions ? [{ collection: collection.slug, from, to: field.name, entries, versions }] : [];
		}),
	);
}

/** Removes the nulls left under old names: they are no values, and a save refuses a field the config doesn't have. */
function dropEmptyOldNames(db: DatabaseSync, config: Config) {
	const stored = [
		['entries', 'data'],
		['entries', 'published'],
		['trash', 'data'],
		['trash', 'published'],
		['versions', 'data'],
	];
	for (const collection of config.collections) {
		for (const { renamedFrom: from } of collection.fields) {
			if (!from) continue;
			for (const [table, column] of stored)
				db.prepare(
					`UPDATE ${table} SET ${column} = json_remove(${column}, '$.${from}') WHERE collection = ? AND json_type(${column}, '$.${from}') = 'null'`,
				).run(collection.slug);
		}
	}
}

/** Stops the server rather than let it treat a renamed field as a new, empty one. */
export function checkRenames(db: DatabaseSync, config: Config) {
	dropEmptyOldNames(db, config);
	const [first] = pendingRenames(db, config);
	if (!first) return;
	throw new Error(
		`collection "${first.collection}": field "${first.from}" was renamed to "${first.to}", and its values are still stored under the old name. Run "brace-cms rename" to move them.`,
	);
}

/** Moves the stored values to the new names, all or nothing: entries, published copies and versions. */
export function applyRenames(db: DatabaseSync, config: Config): Rename[] {
	const renames = pendingRenames(db, config);
	if (!renames.length) return renames;
	/** The document with the key moved; undefined when it doesn't have the old one. */
	const moved = (json: string | null, { collection, from, to }: Rename) => {
		if (json === null) return undefined;
		const doc = JSON.parse(json) as Record<string, unknown>;
		if (!(from in doc)) return undefined;
		if (doc[to] != null && doc[from] != null) {
			throw new Error(
				`collection "${collection}": an entry has values under both "${from}" and "${to}", so nothing was moved`,
			);
		}
		// of the two keys, the one that goes: the new one makes way for a value, a null under the old name never does
		const dropped = doc[from] == null && to in doc ? from : to;
		// in place, so the keys keep their order
		return JSON.stringify(
			Object.fromEntries(
				Object.entries(doc)
					.filter(([name]) => name !== dropped)
					.map(([name, value]) => [name === from ? to : name, value]),
			),
		);
	};
	db.exec('BEGIN');
	try {
		for (const rename of renames) {
			for (const table of ['entries', 'trash']) {
				const rows = db
					.prepare(`SELECT id, data, published, locale_changes, locale_review FROM ${table} WHERE collection = ?`)
					.all(rename.collection) as {
					id: string;
					data: string;
					published: string | null;
					locale_changes: string | null;
					locale_review: string | null;
				}[];
				const update = db.prepare(
					`UPDATE ${table} SET data = ?, published = ?, locale_changes = ?, locale_review = ?, revision = revision + 1 WHERE id = ?`,
				);
				for (const row of rows) {
					const data = moved(row.data, rename);
					const published = moved(row.published, rename);
					const changes = moved(row.locale_changes, rename);
					const review = moved(row.locale_review, rename);
					if ([data, published, changes, review].every((value) => value === undefined)) continue;
					update.run(
						data ?? row.data,
						published ?? row.published,
						changes ?? row.locale_changes,
						review ?? row.locale_review,
						row.id,
					);
				}
			}
			const versions = db.prepare('SELECT id, data FROM versions WHERE collection = ?').all(rename.collection) as {
				id: number;
				data: string;
			}[];
			const updateVersion = db.prepare('UPDATE versions SET data = ? WHERE id = ?');
			for (const row of versions) {
				const data = moved(row.data, rename);
				if (data !== undefined) updateVersion.run(data, row.id);
			}
			renameLocalized(db, rename);
		}
		// brace-cms rename runs without the server's triggers
		markEntriesChanged(db);
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
	return renames;
}

/** The record of localized fields names them too; left as it was, their values would be wrapped again. */
function renameLocalized(db: DatabaseSync, { collection, from, to }: Rename) {
	const saved = db.prepare(`SELECT value FROM settings WHERE key = 'localized_fields'`).get() as
		| { value: string }
		| undefined;
	if (!saved) return;
	const record = JSON.parse(saved.value) as { fields: Record<string, string[]> };
	const names = record.fields[collection];
	if (!names?.includes(from)) return;
	record.fields[collection] = names.map((name) => (name === from ? to : name));
	db.prepare(`UPDATE settings SET value = ? WHERE key = 'localized_fields'`).run(JSON.stringify(record));
}
