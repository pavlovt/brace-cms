// Content as JSON: `brace-cms export`, `import` and `seed`. A data load, so no hooks run, no
// webhooks are sent and no access rules apply. Uploaded files are not part of it, only their rows.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
	fillRowIds,
	isPerSite,
	localeInfo,
	rowFields,
	siteInfo,
	slugify,
	slugSource,
	validate,
	withSystemCollections,
	type Collection,
	type Config,
	type Field,
} from '@brace-cms/schema';
import { singleId, syncLocalizedFields, syncSites, syncUniqueIndexes, type Row } from './db.ts';
import { safeFilename } from './media.ts';
import { inCycle, syncOrder } from './order.ts';
import { checkRenames } from './renames.ts';
import { syncSearch } from './search.ts';
import { syncReferences } from './references.ts';
import { createVersions } from './versions.ts';

export type ExportedEntry = {
	collection: string;
	id: string;
	site: string | null;
	data: Record<string, unknown>;
	/** The published copy; null when the entry isn't published. */
	published: Record<string, unknown> | null;
	publishedAt: string | null;
	createdAt: string;
	updatedAt: string;
	stage: string | null;
	/** The place in an orderable collection. */
	order?: number;
};

type MediaRow = {
	id: string;
	filename: string;
	mime_type: string;
	size: number;
	width: number | null;
	height: number | null;
	alt: string | null;
	focal_x: number | null;
	focal_y: number | null;
	created_at: string;
	site: string | null;
	/** Missing from exports made before there were folders and tags. */
	folder?: string | null;
	/** A JSON list, as it is stored. */
	tags?: string | null;
	/** 1 for a private file. Missing from exports made before there were private files. */
	private?: number | null;
};

export type ExportFile = {
	format: 'brace-cms';
	version: 1;
	exportedAt: string;
	entries: ExportedEntry[];
	media: MediaRow[];
};

export type ImportResult = { created: number; updated: number; problems: string[] };

const mediaColumns = [
	'id',
	'filename',
	'mime_type',
	'size',
	'width',
	'height',
	'alt',
	'focal_x',
	'focal_y',
	'created_at',
	'site',
	'folder',
	'tags',
	'private',
] as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isTagList = (text: unknown) => {
	try {
		const list: unknown = JSON.parse(String(text));
		return Array.isArray(list) && list.every((tag) => typeof tag === 'string');
	} catch {
		return false;
	}
};

/** Only the fields of the content model: a removed field's old values stay behind. */
const known = (collection: Collection, doc: Record<string, unknown>) =>
	Object.fromEntries(Object.entries(doc).filter(([name]) => collection.fields.some((f) => f.name === name)));

export function exportData(db: DatabaseSync, config: Config): ExportFile {
	// the flag entries are part of the content, though the config of the CLI doesn't list their collection
	config = withSystemCollections(config);
	// an export of renamed fields would leave their values out
	checkRenames(db, config);
	const select = db.prepare('SELECT * FROM entries WHERE collection = ? ORDER BY created_at, id');
	const entries = config.collections.flatMap((collection) =>
		(select.all(collection.slug) as unknown as Row[]).map(
			(row): ExportedEntry => ({
				collection: row.collection,
				id: row.id,
				site: row.site,
				data: known(collection, JSON.parse(row.data)),
				published: row.published === null ? null : known(collection, JSON.parse(row.published)),
				publishedAt: row.published_at,
				createdAt: row.created_at,
				updatedAt: row.updated_at,
				stage: row.stage,
				...(collection.orderable && row.sort_order !== null ? { order: row.sort_order } : {}),
			}),
		),
	);
	const media = db
		.prepare(`SELECT ${mediaColumns.join(', ')} FROM media ORDER BY created_at, id`)
		.all() as unknown as MediaRow[];
	return { format: 'brace-cms', version: 1, exportedAt: new Date().toISOString(), entries, media };
}

/**
 * Writes the entries and media rows of a file: a new id is created, a known one updated. Nothing
 * is written when anything has a problem, or with `dryRun`.
 *
 * Only `collection` and `data` are needed per entry, so a seed file can be written by hand:
 * `published: true` publishes the data, and an empty slug is made from its source field.
 */
export function importData(db: DatabaseSync, config: Config, file: unknown, { dryRun = false } = {}): ImportResult {
	const result: ImportResult = { created: 0, updated: 0, problems: [] };
	const input = file as { format?: unknown; version?: unknown; entries?: unknown; media?: unknown };
	if (!isObject(input) || !Array.isArray(input.entries)) {
		return { ...result, problems: ['not an export: it has no list of entries'] };
	}
	if (input.version !== undefined && input.version !== 1)
		return { ...result, problems: [`unknown format version ${input.version}`] };

	config = withSystemCollections(config);
	checkRenames(db, config);
	syncSites(db, config);
	syncLocalizedFields(db, config);
	syncUniqueIndexes(db, config);
	syncOrder(db, config);
	syncSearch(db, config);
	syncReferences(db, config);

	const locales = localeInfo(config);
	const sites = siteInfo(config);
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));
	const versions = createVersions(db, config.versions);
	const problem = (where: string, message: string) => result.problems.push(`${where}: ${message}`);
	const now = new Date().toISOString();

	const media = (Array.isArray(input.media) ? input.media : []) as MediaRow[];
	for (const [i, row] of media.entries()) {
		// the id and filename make the file's path on disk
		const safe =
			isObject(row) && typeof row.id === 'string' && /^[\w-]+$/.test(row.id) && typeof row.filename === 'string';
		if (!safe || safeFilename(row.filename) !== row.filename)
			problem(`media ${i}`, 'needs an id of letters, digits and "-", and a safe filename');
		else if (typeof row.mime_type !== 'string' || typeof row.size !== 'number')
			problem(`media ${i}`, 'needs a mime_type and a size');
		else if (row.site != null && !sites?.sites.some((s) => s.name === row.site))
			problem(`media ${i}`, `unknown site "${row.site}"`);
		else if ((row.folder != null && typeof row.folder !== 'string') || (row.tags != null && !isTagList(row.tags))) {
			problem(`media ${i}`, 'has a folder or tags that can’t be read');
		} else if (row.private != null && row.private !== 0 && row.private !== 1)
			problem(`media ${i}`, 'private must be 0 or 1');
	}

	/** The entries to write, with their collection and site settled. */
	const wanted: {
		where: string;
		collection: Collection;
		entry: Partial<ExportedEntry> & { id: string; site: string | null };
	}[] = [];
	const inFile = new Map<string, string | null>();
	for (const [i, raw] of (input.entries as unknown[]).entries()) {
		const entry = raw as Partial<ExportedEntry>;
		const collection = isObject(raw) ? bySlug.get(String(entry.collection)) : undefined;
		const where = `entry ${i}${isObject(raw) ? ` (${entry.collection}${entry.id ? ` ${entry.id}` : ''})` : ''}`;
		if (!collection || !isObject(entry.data)) {
			problem(where, collection ? 'has no data' : 'unknown collection');
			continue;
		}
		const site = isPerSite(config, collection) ? (entry.site ?? sites!.defaultSite) : null;
		if (site !== null && !sites!.sites.some((s) => s.name === site)) {
			problem(where, `unknown site "${site}"`);
			continue;
		}
		const id = collection.single ? singleId(collection.slug, site) : (entry.id ?? randomUUID());
		if (typeof id !== 'string' || !/^[\w:.-]{1,200}$/.test(id) || ['.', '..', 'events'].includes(id)) {
			problem(where, 'has an id that can’t be used in a URL');
			continue;
		}
		if (inFile.has(`${collection.slug}/${id}`)) problem(where, 'the same id is in the file twice');
		inFile.set(`${collection.slug}/${id}`, site);
		wanted.push({ where, collection, entry: { ...entry, id, site } });
	}

	const find = db.prepare('SELECT * FROM entries WHERE id = ?');
	const hasMedia = db.prepare('SELECT 1 FROM media WHERE id = ?');
	const mediaIds = new Set(media.map((m) => m?.id));

	/** Whether every relation and upload of a document points to something here or in the file. */
	const checkReferences = (
		where: string,
		fields: Field[],
		doc: Record<string, unknown>,
		site: string | null,
		prefix = '',
	) => {
		const check = (field: Field, value: unknown, path: string) => {
			if (field.type === 'group')
				checkReferences(where, field.fields, value as Record<string, unknown>, site, `${path}.`);
			if (field.type === 'array' || field.type === 'blocks') {
				(value as Record<string, unknown>[]).forEach((row, i) =>
					checkReferences(where, rowFields(field, row)!, row, site, `${path}.${i}.`),
				);
			}
			if (field.type !== 'relation' && field.type !== 'upload') return;
			for (const id of (field.many ? value : [value]) as string[]) {
				if (field.type === 'upload') {
					if (!mediaIds.has(id) && !hasMedia.get(id)) problem(where, `${path}: no file with id "${id}"`);
					continue;
				}
				const key = `${field.to}/${id}`;
				const stored = find.get(id) as Row | undefined;
				const found = inFile.has(key) ? inFile.get(key) : stored?.collection === field.to ? stored.site : undefined;
				if (found === undefined || (isPerSite(config, bySlug.get(field.to)!) && found !== site)) {
					problem(where, `${path}: no ${field.to} entry with id "${id}"`);
				}
			}
		};
		for (const field of fields) {
			const value = doc[field.name];
			if (value == null) continue;
			const path = prefix + field.name;
			if (field.localized && isObject(value)) {
				for (const [code, one] of Object.entries(value)) if (one != null) check(field, one, `${path}.${code}`);
			} else check(field, value, path);
		}
	};

	/** A copy that fits the content model, or undefined. It reads nothing from the database. */
	const prepared = (where: string, collection: Collection, raw: Record<string, unknown>) => {
		const doc = structuredClone(raw);
		for (const field of collection.fields) {
			if (field.type !== 'slug') continue;
			const from = slugSource(collection, field)!;
			const value = doc[field.name];
			const source = doc[from];
			if (field.localized && locales) {
				if (value == null && isObject(source)) {
					const map = Object.entries(source).flatMap(([code, text]) => {
						const slug = typeof text === 'string' ? slugify(text) : '';
						return slug ? [[code, slug]] : [];
					});
					if (map.length) doc[field.name] = Object.fromEntries(map);
				}
			} else if ((value == null || value === '') && typeof source === 'string')
				doc[field.name] = slugify(source) || null;
		}
		fillRowIds(collection.fields, doc);
		const valid = validate(collection, doc, { locales });
		if (!valid.ok) {
			for (const [path, messages] of Object.entries(valid.issues)) problem(where, `${path}: ${messages.join(', ')}`);
			return undefined;
		}
		return valid.data;
	};

	// Checked before the write lock is taken, so that a large file doesn't hold up the server while it is read.
	// What points where is checked inside the transaction, which is where it can be compared with what is stored.
	const copies = new Map<
		unknown,
		{ data: Record<string, unknown> | undefined; published: Record<string, unknown> | null | undefined }
	>();
	for (const { where, collection, entry } of wanted) {
		const data = prepared(where, collection, entry.data!);
		const live = entry.published as unknown;
		const published = live === true ? data : isObject(live) ? prepared(`${where} published`, collection, live) : null;
		copies.set(entry, { data, published });
	}

	const insert = db.prepare(
		`INSERT INTO entries (id, collection, data, created_at, updated_at, published, published_at, stage, site, revision)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, coalesce((SELECT revision FROM trash WHERE id = ?), 0) + 1)`,
	);
	// a write of the draft, so its revision rises, even when the file keeps its updatedAt
	const update = db.prepare(
		'UPDATE entries SET data = ?, updated_at = ?, published = ?, published_at = ?, stage = ?, site = ?, revision = revision + 1 WHERE id = ?',
	);
	const setOrder = db.prepare('UPDATE entries SET sort_order = ? WHERE id = ?');
	// an entry the file brings back is no longer deleted; it comes back with a revision no tag of its first life names
	const untrash = db.prepare('DELETE FROM trash WHERE id = ?');
	const upsertMedia = db.prepare(
		`INSERT INTO media (${mediaColumns.join(', ')}) VALUES (${mediaColumns.map(() => '?').join(', ')})
		 ON CONFLICT (id) DO UPDATE SET ${mediaColumns
				.slice(1)
				.map((c) => `${c} = excluded.${c}`)
				.join(', ')}`,
	);

	db.exec('BEGIN');
	try {
		if (!result.problems.length) {
			for (const row of media)
				upsertMedia.run(...mediaColumns.map((c) => row[c] ?? (c === 'created_at' ? now : c === 'private' ? 0 : null)));
		}
		for (const { where, collection, entry } of wanted) {
			const existing = find.get(entry.id) as Row | undefined;
			if (existing && existing.collection !== collection.slug) {
				problem(where, `the id belongs to an entry of ${existing.collection}`);
				continue;
			}
			const { data, published } = copies.get(entry)!;
			if (!data || published === undefined) continue;
			checkReferences(where, collection.fields, data, entry.site);
			if (isObject(entry.published)) checkReferences(`${where} published`, collection.fields, published!, entry.site);
			const stage = collection.workflow?.stages.some((s) => s.name === entry.stage) ? entry.stage! : null;
			const updatedAt = entry.updatedAt ?? now;
			const publishedAt = published ? (entry.publishedAt ?? now) : null;
			const text = JSON.stringify(data);
			const liveText = published ? JSON.stringify(published) : null;
			try {
				if (existing) update.run(text, updatedAt, liveText, publishedAt, stage, entry.site, entry.id);
				else
					insert.run(
						entry.id,
						collection.slug,
						text,
						entry.createdAt ?? now,
						updatedAt,
						liveText,
						publishedAt,
						stage,
						entry.site,
						entry.id,
					);
			} catch (e) {
				if (!String((e as Error).message).includes('UNIQUE')) throw e;
				problem(where, 'a value that must be unique is taken');
				continue;
			}
			if (collection.orderable && Number.isInteger(entry.order)) setOrder.run(entry.order!, entry.id);
			untrash.run(entry.id);
			versions.record(collection.slug, entry.id, text, 'save', 'import');
			if (liveText) versions.record(collection.slug, entry.id, liveText, 'publish', 'import');
			result[existing ? 'updated' : 'created']++;
		}
		// only now are all parents there to follow
		for (const { where, collection, entry } of wanted) {
			if (collection.tree && inCycle(db, collection.slug, entry.id))
				problem(where, 'parent: an entry can’t be inside itself');
		}
		syncOrder(db, config);
		db.exec(dryRun || result.problems.length ? 'ROLLBACK' : 'COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
	return result;
}

/** Whether there is no content yet, which is the only time `seed` writes. */
export const isEmptyDatabase = (db: DatabaseSync) => !db.prepare('SELECT 1 FROM entries LIMIT 1').get();
