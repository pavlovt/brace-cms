import type { DatabaseSync } from 'node:sqlite';
import { eachFieldDeep, richTextFiles, rowFields, type Config, type Field } from '@brace-cms/schema';
import { eachBatchOfEntries, entriesStamp, type Row } from './db.ts';

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Where a stored document points to one entry, as paths such as `author`, `credits.0.person` or,
 * for a localized field, `author.bg`. A file is also pointed to by a rich text that shows or links to it.
 */
export function pathsTo(fields: Field[], doc: Record<string, unknown>, to: string, id: string): string[] {
	const found: string[] = [];
	const walk = (field: Field, value: unknown, path: string) => {
		if (field.type === 'relation' || field.type === 'upload') {
			if (
				(field.type === 'upload' ? to === uploadTarget : field.to === to) &&
				(value === id || (Array.isArray(value) && value.includes(id)))
			)
				found.push(path);
		} else if (field.type === 'richText') {
			if (to === uploadTarget && richTextFiles(value).ids.includes(id)) found.push(path);
		} else if (field.type === 'group') {
			if (isObject(value)) visit(field.fields, value, `${path}.`);
		} else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			value.forEach((row, i) => {
				if (!isObject(row)) return;
				const inside = rowFields(field, row);
				if (inside) visit(inside, row, `${path}.${i}.`);
			});
		}
	};
	const visit = (list: Field[], values: Record<string, unknown>, prefix: string) => {
		for (const field of list) {
			const value = values[field.name];
			const path = `${prefix}${field.name}`;
			if (!field.localized) walk(field, value, path);
			else if (isObject(value)) for (const [code, one] of Object.entries(value)) walk(field, one, `${path}.${code}`);
		}
	};
	visit(fields, doc, '');
	return found;
}

/** Every `[collection, id]` a stored document points to, in relation fields at any depth and in any locale. */
export function relationsIn(fields: Field[], doc: Record<string, unknown>): [string, string][] {
	return pointersIn(fields, doc, 'relation').map(([field, id]) => [(field as Field & { type: 'relation' }).to, id]);
}

/** Every file id a stored document holds, in upload fields at any depth and in any locale. */
export function uploadsIn(fields: Field[], doc: Record<string, unknown>): string[] {
	return pointersIn(fields, doc, 'upload').map(([, id]) => id);
}

/** Every file id the rich texts of a stored document show or link to, at any depth and in any locale. */
export function textFilesIn(fields: Field[], doc: Record<string, unknown>): string[] {
	return pointersIn(fields, doc, 'richText').map(([, id]) => id);
}

function pointersIn(
	fields: Field[],
	doc: Record<string, unknown>,
	type: 'relation' | 'upload' | 'richText',
): [Field, string][] {
	const found: [Field, string][] = [];
	const walk = (field: Field, value: unknown) => {
		if (field.type === type) {
			const ids = type === 'richText' ? richTextFiles(value).ids : Array.isArray(value) ? value : [value];
			for (const id of ids) if (typeof id === 'string') found.push([field, id]);
		} else if (field.type === 'group') {
			if (isObject(value)) visit(field.fields, value);
		} else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			for (const row of value) {
				if (!isObject(row)) continue;
				const inside = rowFields(field, row);
				if (inside) visit(inside, row);
			}
		}
	};
	const visit = (list: Field[], values: Record<string, unknown>) => {
		for (const field of list) {
			const value = values[field.name];
			if (!field.localized) walk(field, value);
			else if (isObject(value)) for (const one of Object.values(value)) walk(field, one);
		}
	};
	visit(fields, doc);
	return found;
}

/** What `entry_refs.to_collection` holds for a file: not a collection slug, which always starts with a letter. */
export const uploadTarget = '@upload';

export type Reference = { collection: string; row: Row; fields: string[] };

/**
 * Keeps `entry_refs` up to date: one row for each entry that points to another, in its draft or its published
 * copy, so that asking what points to an entry reads a few rows instead of every entry's JSON. It is rebuilt when
 * the fields change, and kept by triggers afterwards. Like the search index, the triggers call a function of this
 * process, so they are TEMP: what another connection writes isn't tracked until the next rebuild, which a
 * `markEntriesChanged` of that connection brings about when the server next starts.
 */
export function syncReferences(db: DatabaseSync, config: Config) {
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));
	db.exec(`
		CREATE TABLE IF NOT EXISTS entry_refs (
			to_collection TEXT NOT NULL,
			to_id TEXT NOT NULL,
			from_id TEXT NOT NULL,
			PRIMARY KEY (to_collection, to_id, from_id)
		) WITHOUT ROWID;
		CREATE INDEX IF NOT EXISTS entry_refs_from ON entry_refs (from_id);
	`);
	db.function('brace_refs', (slug, data, published) => {
		const collection = bySlug.get(String(slug));
		if (!collection) return '[]';
		const seen = new Set<string>();
		for (const copy of [data, published]) {
			if (typeof copy !== 'string') continue;
			const doc = JSON.parse(copy);
			for (const [to, id] of relationsIn(collection.fields, doc)) seen.add(JSON.stringify([to, id]));
			for (const id of [...uploadsIn(collection.fields, doc), ...textFilesIn(collection.fields, doc)])
				seen.add(JSON.stringify([uploadTarget, id]));
		}
		return `[${[...seen].join(',')}]`;
	});

	const wanted = JSON.stringify(
		// entries: so that what was written without the triggers is counted too
		{ version: 3, entries: entriesStamp(db), collections: config.collections.map((c) => [c.slug, c.fields]) },
		(_, value) => (typeof value === 'function' ? 'function' : value),
	);
	const insertFor = (row: 'new' | 'e') =>
		`INSERT OR IGNORE INTO main.entry_refs (to_collection, to_id, from_id)
		 SELECT json_extract(r.value, '$[0]'), json_extract(r.value, '$[1]'), ${row}.id
		 FROM json_each(brace_refs(${row}.collection, ${row}.data, ${row}.published)) r`;
	const saved = db.prepare(`SELECT value FROM settings WHERE key = 'references_index'`).get() as
		| { value: string }
		| undefined;
	if (saved?.value !== wanted) {
		db.exec('BEGIN');
		try {
			db.exec('DELETE FROM entry_refs');
			const fill = insertFor('e').replace('FROM json_each', 'FROM main.entries e, json_each');
			// with exec(), as a slow batch is no hint for an index that is missing (`warnWhenSlow`)
			eachBatchOfEntries(db, (after, last) => db.exec(`${fill} WHERE e.rowid > ${after} AND e.rowid <= ${last}`));
			db.prepare(
				`INSERT INTO settings (key, value) VALUES ('references_index', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			).run(wanted);
			db.exec('COMMIT');
		} catch (e) {
			db.exec('ROLLBACK');
			throw e;
		}
	}

	db.exec(`
		DROP TRIGGER IF EXISTS temp.entry_refs_insert;
		DROP TRIGGER IF EXISTS temp.entry_refs_update;
		DROP TRIGGER IF EXISTS temp.entry_refs_delete;
		CREATE TEMP TRIGGER entry_refs_insert AFTER INSERT ON main.entries BEGIN ${insertFor('new')}; END;
		CREATE TEMP TRIGGER entry_refs_update AFTER UPDATE OF id, collection, data, published ON main.entries BEGIN
			DELETE FROM main.entry_refs WHERE from_id = old.id;
			${insertFor('new')};
		END;
		CREATE TEMP TRIGGER entry_refs_delete AFTER DELETE ON main.entries BEGIN
			DELETE FROM main.entry_refs WHERE from_id = old.id;
		END;
	`);
}

/** The entries that point to an entry, in their draft or their published copy. Versions don't count. */
export function createReferences(db: DatabaseSync, config: Config) {
	// the collections that can point to each collection
	const sources = new Map<string, Config['collections']>();
	for (const collection of config.collections) {
		const targets = new Set<string>();
		eachFieldDeep(collection.fields, (field) => {
			if (field.type === 'relation') targets.add(field.to);
		});
		for (const target of targets) sources.set(target, [...(sources.get(target) ?? []), collection]);
	}
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));
	const holdingFile = db.prepare(
		`SELECT e.* FROM entry_refs r JOIN entries e ON e.id = r.from_id
		 WHERE r.to_collection = '${uploadTarget}' AND r.to_id = ? ORDER BY e.updated_at DESC, e.id`,
	);
	// the trash isn't in entry_refs, as nothing reads it often; instr() leaves few rows to look into
	const trashedHoldingFile = db.prepare(
		`SELECT * FROM trash WHERE instr(data, ?) > 0 OR instr(COALESCE(published, ''), ?) > 0 ORDER BY deleted_at DESC, id`,
	);
	const fieldsOf = (row: Row, id: string) => {
		const source = bySlug.get(row.collection);
		if (!source) return [];
		const copies = [row.data, row.published].filter((copy): copy is string => copy !== null);
		return [...new Set(copies.flatMap((copy) => pathsTo(source.fields, JSON.parse(copy), uploadTarget, id)))];
	};
	// entry_refs says which entries may point here; pathsTo says where, and in which copy
	const holding = db.prepare(
		`SELECT e.* FROM entry_refs r JOIN entries e ON e.id = r.from_id
		 WHERE r.to_collection = ? AND r.to_id = ? AND e.collection = ? ORDER BY e.updated_at DESC, e.id`,
	);
	const publishedHolding = db.prepare(
		`SELECT e.collection, e.id FROM entry_refs r JOIN entries e ON e.id = r.from_id
		 WHERE r.to_collection = ? AND r.to_id = ? AND e.published IS NOT NULL`,
	);
	return {
		/**
		 * The published entries that point to these, and those that point to them, `levels` deep, for the cache
		 * tags a change of these makes stale. Past `cap` of them, the collections that can point to these that
		 * deep instead, as finding them all would take too long.
		 */
		embedders(
			entries: { collection: string; id: string }[],
			{ levels = 3, cap = 500 } = {},
		): { entries: { collection: string; id: string }[] } | { collections: string[] } {
			const key = (e: { collection: string; id: string }) => `${e.collection}\n${e.id}`;
			const seen = new Set(entries.map(key));
			const found: { collection: string; id: string }[] = [];
			let level = entries;
			for (let depth = 0; depth < levels && level.length; depth++) {
				const next: { collection: string; id: string }[] = [];
				for (const to of level) {
					for (const from of publishedHolding.all(to.collection, to.id) as { collection: string; id: string }[]) {
						if (seen.has(key(from))) continue;
						seen.add(key(from));
						next.push(from);
					}
				}
				found.push(...next);
				if (found.length > cap) {
					const collections = new Set<string>();
					let targets = [...new Set(entries.map((e) => e.collection))];
					for (let i = 0; i < levels; i++) {
						targets = targets.flatMap((to) => (sources.get(to) ?? []).map((source) => source.slug));
						for (const slug of targets) collections.add(slug);
						targets = [...new Set(targets)];
					}
					return { collections: [...collections] };
				}
				level = next;
			}
			return { entries: found };
		},
		/**
		 * The entries that hold a file in an upload field or a rich text, in their draft or published copy, and the
		 * ones in the trash, which come back when restored. `fields` are the paths to it.
		 */
		uploads(id: string): (Reference & { trashed: boolean })[] {
			const found = (rows: unknown, trashed: boolean) =>
				(rows as Row[]).map((row) => ({ collection: row.collection, row, fields: fieldsOf(row, id), trashed }));
			return [...found(holdingFile.all(id), false), ...found(trashedHoldingFile.all(id, id), true)].filter(
				(one) => one.fields.length,
			);
		},
		to(collection: string, id: string): Reference[] {
			return (sources.get(collection) ?? []).flatMap((source) =>
				(holding.all(collection, id, source.slug) as unknown as Row[]).flatMap((row) => {
					// an entry that points to itself doesn't hold itself in place
					if (source.slug === collection && row.id === id) return [];
					const copies = [row.data, row.published].filter((copy): copy is string => copy !== null);
					const fields = [
						...new Set(copies.flatMap((copy) => pathsTo(source.fields, JSON.parse(copy), collection, id))),
					];
					return fields.length ? [{ collection: source.slug, row, fields }] : [];
				}),
			);
		},
	};
}
