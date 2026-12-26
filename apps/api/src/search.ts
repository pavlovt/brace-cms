// Full-text search: an FTS5 index over the text of every entry, kept current by triggers.
import type { DatabaseSync } from 'node:sqlite';
import { isEmpty, localeInfo, richTextToText, type Config, type Field } from '@brace-cms/schema';
import { eachBatchOfEntries, entriesStamp } from './db.ts';

/** Trigrams match any part of a word, and so also Arabic with its attached articles. */
const tokenizer = 'trigram remove_diacritics 1';
/** The vowel marks and tatweel of Arabic: text with and without them should match. */
const arabicMarks = /[ؐ-ؚـً-ٰٟۖ-ۜ۟-۪ۤۧۨ-ۭ]/g;
const clean = (text: string) => text.normalize('NFC').replace(arabicMarks, '');

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The searched text in a field's value. Bump `version` below when this changes. */
function textOf(field: Field, value: unknown): string[] {
	const of = (fields: Field[], row: unknown) => (isObject(row) ? fields.flatMap((f) => textOf(f, row[f.name])) : []);
	switch (field.type) {
		case 'text':
		case 'textarea':
			return typeof value === 'string' ? [value] : [];
		case 'richText':
			return [richTextToText(value)];
		case 'tags':
			return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string') : [];
		case 'group':
			return of(field.fields, value);
		case 'array':
			return Array.isArray(value) ? value.flatMap((row) => of(field.fields, row)) : [];
		case 'blocks':
			return Array.isArray(value)
				? value.flatMap((row) =>
						of(field.blocks.find((b) => b.slug === (row as { blockType?: string })?.blockType)?.fields ?? [], row),
					)
				: [];
		default:
			return [];
	}
}

/**
 * Creates the search index and its triggers, rebuilding the index when the config changes what it
 * holds. One row per entry, with the row's `rowid`: `d` and `p` hold the text of the fields that
 * aren't localized, in the draft and the published copy, and `d0`, `p0`… the localized text in each
 * locale. Fields with a read rule are never in it.
 *
 * The triggers call a function of this process, so they are TEMP: other connections, such as the
 * sqlite3 shell, can still write, and what they write isn't indexed until the next rebuild. One that
 * calls `markEntriesChanged` gets that rebuild when the server next starts.
 */
export function syncSearch(db: DatabaseSync, config: Config) {
	const info = localeInfo(config);
	const locales = info?.locales ?? [];
	// by position, so that a code such as pt-BR never appears in SQL
	const columns = ['d', 'p'].flatMap((v) => [v, ...locales.map((_, i) => `${v}${i}`)]);
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));

	// the columns of one copy are asked for one after another, so it is parsed once
	let lastJson: string | undefined;
	let lastDoc: Record<string, unknown> = {};
	db.function('brace_search_text', (slug, json, locale) => {
		const collection = bySlug.get(String(slug));
		if (!collection || typeof json !== 'string') return null;
		if (json !== lastJson) {
			lastDoc = JSON.parse(json);
			lastJson = json;
		}
		const code = typeof locale === 'number' || typeof locale === 'bigint' ? locales[Number(locale)] : null;
		const parts = collection.fields
			.filter((f) => !f.access?.read && (!!f.localized && !!info) === (code !== null))
			.flatMap((f) => {
				const value = lastDoc[f.name];
				if (code === null) return textOf(f, value);
				if (!isObject(value)) return [];
				// as the API reads it: the default locale's value where this one has none
				return textOf(f, isEmpty(value[code]) ? value[info!.defaultLocale] : value[code]);
			});
		return clean(parts.join('\n')).trim() || null;
	});

	const names = columns.join(', ');
	const values = (row: string) =>
		columns
			.map(
				(c) =>
					`brace_search_text(${row}.collection, ${row}.${c.startsWith('d') ? 'data' : 'published'}, ${c.slice(1) || 'NULL'})`,
			)
			.join(', ');

	const wanted = JSON.stringify(
		{
			version: 2,
			// so that what was written without the triggers is indexed too
			entries: entriesStamp(db),
			tokenizer,
			locales,
			defaultLocale: info?.defaultLocale ?? null,
			collections: config.collections.map((c) => [c.slug, c.fields]),
		},
		// so that adding or removing a read rule rebuilds too
		(_, value) => (typeof value === 'function' ? 'function' : value),
	);
	const saved = db.prepare(`SELECT value FROM settings WHERE key = 'search_index'`).get() as
		| { value: string }
		| undefined;
	if (saved?.value !== wanted || !db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'entries_search'`).get()) {
		db.exec('BEGIN');
		try {
			db.exec('DROP TABLE IF EXISTS entries_search');
			db.exec(
				`CREATE VIRTUAL TABLE entries_search USING fts5(${names}, content='', contentless_delete=1, tokenize='${tokenizer}')`,
			);
			// with exec(), as a slow batch is no hint for an index that is missing (`warnWhenSlow`)
			eachBatchOfEntries(db, (after, last) =>
				db.exec(
					`INSERT INTO entries_search (rowid, ${names}) SELECT rowid, ${values('entries')} FROM entries WHERE rowid > ${after} AND rowid <= ${last}`,
				),
			);
			db.prepare(
				`INSERT INTO settings (key, value) VALUES ('search_index', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			).run(wanted);
			db.exec('COMMIT');
		} catch (e) {
			db.exec('ROLLBACK');
			throw e;
		}
	}

	// the row is cleared first: a number freed by an outside delete may still be in the index
	const index = `DELETE FROM entries_search WHERE rowid = new.rowid;
		INSERT INTO entries_search (rowid, ${names}) VALUES (new.rowid, ${values('new')});`;
	db.exec(`
		DROP TRIGGER IF EXISTS temp.entries_search_insert;
		DROP TRIGGER IF EXISTS temp.entries_search_update;
		DROP TRIGGER IF EXISTS temp.entries_search_delete;
		CREATE TEMP TRIGGER entries_search_insert AFTER INSERT ON main.entries BEGIN ${index} END;
		CREATE TEMP TRIGGER entries_search_update AFTER UPDATE OF data, published ON main.entries
			WHEN old.data IS NOT new.data OR old.published IS NOT new.published BEGIN ${index} END;
		CREATE TEMP TRIGGER entries_search_delete AFTER DELETE ON main.entries BEGIN
			DELETE FROM entries_search WHERE rowid = old.rowid;
		END;
	`);
}

/**
 * What was typed as an FTS5 query over `columns`: every word must be there. Words are quoted, so
 * nothing in them is query syntax. The index can't look up less than three characters, so shorter
 * words are left out; null when none remain.
 */
export function searchMatch(input: string, columns: string[]): string | null {
	const words = clean(input.replace(/\p{Cc}/gu, ' '))
		.split(/\s+/)
		.filter((word) => [...word].length >= 3)
		.slice(0, 16);
	if (!words.length) return null;
	return `{${columns.join(' ')}} : (${words.map((word) => `"${word.replace(/"/g, '""')}"`).join(' ')})`;
}
