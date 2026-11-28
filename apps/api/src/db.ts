import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
			published_at TEXT
		);
		CREATE INDEX IF NOT EXISTS entries_collection ON entries (collection, updated_at);
		CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			password_hash TEXT NOT NULL,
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
	`);
	migrate(db);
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
}
