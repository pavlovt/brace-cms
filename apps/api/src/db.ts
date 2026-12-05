import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isUnique, type Config } from '@brace-cms/schema';

/**
 * Every collection shares one table: the fields live in the `data` JSON column,
 * so adding a collection or a field needs no migration.
 */
export function openDb(path: string): DatabaseSync {
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA foreign_keys = ON;
		CREATE TABLE IF NOT EXISTS entries (
			id TEXT PRIMARY KEY,
			collection TEXT NOT NULL,
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			published TEXT CHECK (published IS NULL OR json_valid(published)),
			published_at TEXT,
			created_by TEXT,
			stage TEXT
		);
		CREATE INDEX IF NOT EXISTS entries_collection ON entries (collection, updated_at);
		CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL DEFAULT 'admin',
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS invites (
			id TEXT PRIMARY KEY,
			token_hash TEXT NOT NULL UNIQUE,
			email TEXT NOT NULL,
			role TEXT NOT NULL,
			user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
			created_by TEXT,
			expires_at TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS sessions (
			token_hash TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
			expires_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS api_keys (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			prefix TEXT NOT NULL,
			key_hash TEXT NOT NULL UNIQUE,
			access TEXT NOT NULL CHECK (access IN ('read', 'write')),
			collections TEXT CHECK (collections IS NULL OR json_valid(collections)),
			created_at TEXT NOT NULL,
			last_used_at TEXT
		);
		CREATE TABLE IF NOT EXISTS media (
			id TEXT PRIMARY KEY,
			filename TEXT NOT NULL,
			mime_type TEXT NOT NULL,
			size INTEGER NOT NULL,
			width INTEGER,
			height INTEGER,
			alt TEXT,
			focal_x REAL,
			focal_y REAL,
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS versions (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			collection TEXT NOT NULL,
			entry_id TEXT NOT NULL,
			kind TEXT NOT NULL CHECK (kind IN ('save', 'publish', 'restore', 'autosave')),
			author TEXT,
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS versions_entry ON versions (collection, entry_id, id);
		CREATE TABLE IF NOT EXISTS settings (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS schedules (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			collection TEXT NOT NULL,
			entry_id TEXT NOT NULL,
			action TEXT NOT NULL CHECK (action IN ('publish', 'unpublish')),
			at TEXT NOT NULL,
			author TEXT,
			created_at TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS schedules_at ON schedules (at);
		CREATE TABLE IF NOT EXISTS releases (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			status TEXT NOT NULL CHECK (status IN ('open', 'published')),
			scheduled_at TEXT,
			published_at TEXT,
			created_by TEXT,
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS release_items (
			release_id TEXT NOT NULL,
			collection TEXT NOT NULL,
			entry_id TEXT NOT NULL,
			action TEXT NOT NULL CHECK (action IN ('publish', 'unpublish')),
			skipped INTEGER NOT NULL DEFAULT 0,
			UNIQUE (release_id, collection, entry_id)
		);
		CREATE TABLE IF NOT EXISTS webhooks (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			url TEXT NOT NULL,
			events TEXT NOT NULL CHECK (json_valid(events)),
			secret TEXT NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS webhook_deliveries (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			webhook_id TEXT NOT NULL,
			event TEXT NOT NULL,
			payload TEXT NOT NULL,
			status TEXT NOT NULL CHECK (status IN ('pending', 'success', 'failed')),
			attempts INTEGER NOT NULL,
			next_attempt_at TEXT,
			created_at TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries (status, next_attempt_at);
		CREATE TABLE IF NOT EXISTS audit_log (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			at TEXT NOT NULL,
			actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'key', 'system', 'anonymous')),
			actor TEXT,
			actor_id TEXT,
			action TEXT NOT NULL,
			collection TEXT,
			entry_id TEXT,
			details TEXT CHECK (details IS NULL OR json_valid(details)),
			ip TEXT,
			user_agent TEXT
		);
		CREATE INDEX IF NOT EXISTS audit_at ON audit_log (at);
		CREATE INDEX IF NOT EXISTS audit_entry ON audit_log (collection, entry_id, id);
		CREATE TABLE IF NOT EXISTS webhook_attempts (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			delivery_id INTEGER NOT NULL,
			at TEXT NOT NULL,
			status_code INTEGER,
			error TEXT,
			duration_ms INTEGER NOT NULL
		);
	`);
	migrate(db);
	// after the migration, because a 0.1 database has no `published` column before it
	// public lists read only published entries, newest first
	db.exec(
		'CREATE INDEX IF NOT EXISTS entries_published ON entries (collection, published_at, id) WHERE published IS NOT NULL',
	);
	return db;
}

/** Brings a database made by an older version up to date. */
function migrate(db: DatabaseSync) {
	const columns = db.prepare(`SELECT name FROM pragma_table_info('entries')`).all() as { name: string }[];
	if (!columns.some((c) => c.name === 'published')) {
		// 0.1.x had no drafts: everything it stored was live, so it stays published
		db.exec(`
			BEGIN;
			ALTER TABLE entries ADD COLUMN published TEXT CHECK (published IS NULL OR json_valid(published));
			ALTER TABLE entries ADD COLUMN published_at TEXT;
			UPDATE entries SET published = data, published_at = updated_at;
			COMMIT;
		`);
	}
	// 0.4.2 and before had no roles: every user could do everything, so they become admins
	const userColumns = db.prepare(`SELECT name FROM pragma_table_info('users')`).all() as { name: string }[];
	if (!userColumns.some((c) => c.name === 'role')) {
		db.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'`);
	}
	// entries from before have no known creator, so an author can't edit them
	const entryColumns = db.prepare(`SELECT name FROM pragma_table_info('entries')`).all() as { name: string }[];
	if (!entryColumns.some((c) => c.name === 'created_by')) db.exec('ALTER TABLE entries ADD COLUMN created_by TEXT');
	// 0.4.4 and before had no workflows; no stage means the first one
	if (!entryColumns.some((c) => c.name === 'stage')) db.exec('ALTER TABLE entries ADD COLUMN stage TEXT');
	const itemColumns = db.prepare(`SELECT name FROM pragma_table_info('release_items')`).all() as { name: string }[];
	if (!itemColumns.some((c) => c.name === 'skipped')) {
		db.exec('ALTER TABLE release_items ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0');
	}
}

export interface Row {
	id: string;
	collection: string;
	data: string;
	created_at: string;
	updated_at: string;
	/** The published copy of `data`, or null when the entry isn't published. */
	published: string | null;
	published_at: string | null;
	/** The id of the user who created the entry; null for API keys and entries from before 0.4.3. */
	created_by: string | null;
	/** The entry's workflow stage; null means the first, as for entries that never moved. */
	stage: string | null;
}

/** The name of the index that keeps a field unique. */
export const uniqueIndexName = (collection: string, field: string) => `uniq_${collection}_${field}`;

/**
 * Makes the database's unique indexes match the config: one partial index on the JSON value
 * for each unique field, and none left over from fields that are no longer unique.
 */
export function syncUniqueIndexes(db: DatabaseSync, config: Config) {
	const wanted = new Map<string, { collection: string; field: string }>();
	for (const collection of config.collections) {
		for (const field of collection.fields) {
			if (isUnique(field)) {
				wanted.set(uniqueIndexName(collection.slug, field.name), { collection: collection.slug, field: field.name });
			}
		}
	}
	const existing = new Set(
		(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'uniq_*'`).all() as { name: string }[]).map(
			(row) => row.name,
		),
	);
	for (const name of existing) if (!wanted.has(name)) db.exec(`DROP INDEX "${name}"`);
	for (const [name, { collection, field }] of wanted) {
		if (existing.has(name)) continue;
		// slugs and field names are checked by defineConfig, so they are safe inside the SQL text
		try {
			db.exec(
				`CREATE UNIQUE INDEX "${name}" ON entries (json_extract(data, '$.${field}')) WHERE collection = '${collection}'`,
			);
		} catch (e) {
			if (!String((e as Error).message).includes('UNIQUE')) throw e;
			throw new Error(
				`collection "${collection}": field "${field}" has the same value in more than one entry, so it can't be unique. Fix those entries first.`,
			);
		}
	}
}
