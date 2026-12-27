import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isPerSite, isUnique, localeInfo, siteInfo, type Config, type Field } from '@brace-cms/schema';

/** How many rows a clean-up touches before it lets requests through. */
export const batchSize = 500;

/**
 * Runs `step`, which handles at most `batchSize` rows and says how many, until it comes up short. The first
 * run is at once and the rest follow after other work, so clearing out a large table never holds up requests.
 */
export function inBatches(db: DatabaseSync, step: () => number): void {
	if (!db.isOpen || step() < batchSize) return;
	setImmediate(() => inBatches(db, step));
}

/**
 * Runs `step` for all entries, `batchSize` of them at a time: those with a `rowid` above `after` and up to `last`.
 * A statement that hands entries to a function of ours must go through here, since `node:sqlite` keeps every value
 * it has handed over in memory until the statement ends.
 */
export function eachBatchOfEntries(db: DatabaseSync, step: (after: number, last: number) => void): void {
	const next = db.prepare(
		'SELECT max(rowid) AS last FROM (SELECT rowid FROM main.entries WHERE rowid > ? ORDER BY rowid LIMIT ?)',
	);
	for (let after = Number.MIN_SAFE_INTEGER; ; ) {
		const { last } = next.get(after, batchSize) as { last: number | null };
		if (last === null) return;
		step(after, last);
		after = last;
	}
}

/**
 * Runs `fn`, which mustn't await, as one SQLite transaction: all of its writes happen or none. Inside a
 * transaction already open (the caller's) it just runs, so callers may nest it.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
	if (db.isTransaction) return fn();
	db.exec('BEGIN');
	try {
		const result = fn();
		db.exec('COMMIT');
		return result;
	} catch (e) {
		if (db.isTransaction) db.exec('ROLLBACK');
		throw e;
	}
}

const slowStatementMs = 50;

/** The slowest statement of a request so far; `parent` is the request that called this one in process. */
export type Work = { slowest?: { sql: string; ms: number }; parent?: Work };
export const requestWork = new AsyncLocalStorage<Work>();

/** Warns about a statement that takes long, with its SQL, as a hint for the index or the query that is missing. */
function warnWhenSlow(db: DatabaseSync) {
	const prepare = db.prepare.bind(db);
	db.prepare = (sql: string) => {
		const statement = prepare(sql);
		for (const method of ['run', 'get', 'all'] as const) {
			const original = statement[method].bind(statement) as (...args: never[]) => unknown;
			statement[method] = ((...args: never[]) => {
				const started = performance.now();
				try {
					return original(...args);
				} finally {
					const took = performance.now() - started;
					const text = sql.replace(/\s+/g, ' ').trim().slice(0, 300);
					for (let w = requestWork.getStore(); w; w = w.parent)
						if (!w.slowest || took > w.slowest.ms) w.slowest = { sql: text, ms: took };
					if (took > slowStatementMs) console.warn(`brace-cms: a statement took ${Math.round(took)} ms: ${text}`);
				}
			}) as never;
		}
		return statement;
	};
}

/**
 * Says that entries were written without the server's triggers, which keep the search index and
 * `entry_refs` and live only in the server's own connection: by another process, such as
 * `brace-cms rename`, or before the triggers exist. The next `syncSearch` and `syncReferences`, at the
 * latest when the server starts, rebuild both. Call it in the transaction that writes.
 */
export function markEntriesChanged(db: DatabaseSync) {
	db.prepare(
		`INSERT INTO settings (key, value) VALUES ('entries_stamp', '1')
		 ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`,
	).run();
}

/** Changes with each `markEntriesChanged`; the search index and `entry_refs` record the one they were built at. */
export function entriesStamp(db: DatabaseSync): string {
	const row = db.prepare(`SELECT value FROM settings WHERE key = 'entries_stamp'`).get() as
		| { value: string }
		| undefined;
	return String(row?.value ?? '0');
}

/**
 * Every collection shares one table: the fields live in the `data` JSON column,
 * so adding a collection or a field needs no migration.
 */
export function openDb(
	path: string,
	{ synchronous = 'normal' }: { synchronous?: 'normal' | 'full' } = {},
): DatabaseSync {
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA foreign_keys = ON;
		PRAGMA synchronous = ${synchronous === 'full' ? 'FULL' : 'NORMAL'};
		PRAGMA busy_timeout = 5000;
		CREATE TABLE IF NOT EXISTS entries (
			id TEXT PRIMARY KEY,
			collection TEXT NOT NULL,
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			published TEXT CHECK (published IS NULL OR json_valid(published)),
			published_at TEXT,
			created_by TEXT,
			stage TEXT,
			locale_changes TEXT,
			locale_review TEXT,
			site TEXT,
			sort_order INTEGER,
			revision INTEGER NOT NULL DEFAULT 1
		);
		CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			password_hash TEXT NOT NULL,
			role TEXT NOT NULL DEFAULT 'admin',
			created_at TEXT NOT NULL,
			totp_secret TEXT,
			totp_enabled_at TEXT,
			totp_step INTEGER,
			backup_codes TEXT CHECK (backup_codes IS NULL OR json_valid(backup_codes)),
			ai TEXT CHECK (ai IS NULL OR json_valid(ai))
		);
		CREATE TABLE IF NOT EXISTS invites (
			id TEXT PRIMARY KEY,
			token_hash TEXT NOT NULL UNIQUE,
			email TEXT NOT NULL,
			user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
			created_by TEXT,
			expires_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			data TEXT CHECK (data IS NULL OR json_valid(data))
		);
		CREATE TABLE IF NOT EXISTS auth_tokens (
			token_hash TEXT PRIMARY KEY,
			kind TEXT NOT NULL CHECK (kind IN ('reset', 'magic', 'verify', 'exchange')),
			subject TEXT NOT NULL CHECK (subject IN ('user', 'visitor')),
			subject_id TEXT NOT NULL,
			email TEXT NOT NULL,
			extra TEXT,
			expires_at TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS auth_tokens_subject ON auth_tokens (subject, subject_id);
		CREATE TABLE IF NOT EXISTS auth_flows (
			state_hash TEXT PRIMARY KEY,
			provider TEXT NOT NULL,
			audience TEXT NOT NULL,
			code_verifier TEXT NOT NULL,
			nonce TEXT NOT NULL,
			binding_hash TEXT NOT NULL,
			owner_id TEXT,
			return_to TEXT,
			expires_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS identities (
			provider TEXT NOT NULL,
			subject TEXT NOT NULL,
			owner TEXT NOT NULL CHECK (owner IN ('user', 'visitor')),
			owner_id TEXT NOT NULL,
			email TEXT,
			created_at TEXT NOT NULL,
			PRIMARY KEY (provider, subject, owner)
		);
		CREATE INDEX IF NOT EXISTS identities_owner ON identities (owner, owner_id);
		CREATE TABLE IF NOT EXISTS passkeys (
			credential_id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
			public_key BLOB NOT NULL,
			counter INTEGER NOT NULL,
			transports TEXT,
			name TEXT NOT NULL,
			created_at TEXT NOT NULL,
			last_used_at TEXT
		);
		CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);
		CREATE TABLE IF NOT EXISTS visitors (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			password_hash TEXT NOT NULL,
			profile TEXT NOT NULL DEFAULT '{}',
			email_verified_at TEXT,
			created_at TEXT NOT NULL,
			disabled_at TEXT,
			totp_secret TEXT,
			totp_enabled_at TEXT,
			totp_step INTEGER,
			backup_codes TEXT CHECK (backup_codes IS NULL OR json_valid(backup_codes))
		);
		CREATE TABLE IF NOT EXISTS visitor_passkeys (
			credential_id TEXT PRIMARY KEY,
			visitor_id TEXT NOT NULL REFERENCES visitors (id) ON DELETE CASCADE,
			public_key BLOB NOT NULL,
			counter INTEGER NOT NULL,
			transports TEXT,
			name TEXT NOT NULL,
			created_at TEXT NOT NULL,
			last_used_at TEXT
		);
		CREATE INDEX IF NOT EXISTS visitor_passkeys_visitor ON visitor_passkeys (visitor_id);
		CREATE TABLE IF NOT EXISTS visitor_sessions (
			token_hash TEXT PRIMARY KEY,
			visitor_id TEXT NOT NULL REFERENCES visitors (id) ON DELETE CASCADE,
			expires_at TEXT NOT NULL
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
			last_used_at TEXT,
			environment INTEGER NOT NULL DEFAULT 0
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
			created_at TEXT NOT NULL,
			site TEXT,
			folder TEXT,
			tags TEXT CHECK (tags IS NULL OR json_valid(tags)),
			private INTEGER NOT NULL DEFAULT 0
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
		-- deleted entries, apart so that nothing reads them by mistake and their unique values are free
		CREATE TABLE IF NOT EXISTS trash (
			id TEXT PRIMARY KEY,
			collection TEXT NOT NULL,
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			published TEXT,
			published_at TEXT,
			created_by TEXT,
			stage TEXT,
			locale_changes TEXT,
			locale_review TEXT,
			site TEXT,
			sort_order INTEGER,
			deleted_at TEXT NOT NULL,
			deleted_by TEXT,
			revision INTEGER NOT NULL DEFAULT 1
		);
		CREATE INDEX IF NOT EXISTS trash_deleted ON trash (deleted_at);
		CREATE TABLE IF NOT EXISTS submissions (
			id TEXT PRIMARY KEY,
			form TEXT NOT NULL,
			site TEXT,
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS submissions_form ON submissions (form, site, created_at);
		-- the shop's checkouts: one per Stripe Checkout session opened, with its lines priced from the database. Its id
		-- is Stripe's client_reference_id, metadata.checkout and Idempotency-Key; session is Stripe's cs_ id, once it
		-- answered. ip is kept only while it is pending, for the cap of open checkouts per address. processing: Stripe
		-- took a payment that takes days (a bank debit), whose stock stays held until it is paid or fails. Once its order
		-- is made: charged, what Stripe charged (the cap of a refund); taken, the stock the webhook took from each copy of
		-- each product, which cancelling puts back; restocked_at, when it was put back, so it never is twice
		CREATE TABLE IF NOT EXISTS checkouts (
			id TEXT PRIMARY KEY,
			session TEXT UNIQUE,
			status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'expired', 'failed')),
			site TEXT,
			email TEXT,
			visitor_id TEXT,
			ip TEXT,
			lines TEXT NOT NULL CHECK (json_valid(lines)),
			total INTEGER NOT NULL,
			currency TEXT NOT NULL,
			payment_intent TEXT,
			order_id TEXT,
			created_at TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			completed_at TEXT,
			charged INTEGER,
			taken TEXT CHECK (taken IS NULL OR json_valid(taken)),
			restocked_at TEXT
		);
		CREATE INDEX IF NOT EXISTS checkouts_status ON checkouts (status, expires_at);
		CREATE INDEX IF NOT EXISTS checkouts_ip ON checkouts (ip) WHERE ip IS NOT NULL;
		-- a refund names the payment; completed checkouts are kept, so this is looked up by an index
		CREATE INDEX IF NOT EXISTS checkouts_payment_intent ON checkouts (payment_intent) WHERE payment_intent IS NOT NULL;
		-- a refund, a cancel and each write of an order find the order's checkout
		CREATE INDEX IF NOT EXISTS checkouts_order ON checkouts (order_id) WHERE order_id IS NOT NULL;
		-- stock held by a pending checkout until expires_at; variant is the id of the variant's row, '' for the product
		CREATE TABLE IF NOT EXISTS reservations (
			checkout_id TEXT NOT NULL REFERENCES checkouts (id) ON DELETE CASCADE,
			product TEXT NOT NULL,
			variant TEXT NOT NULL DEFAULT '',
			quantity INTEGER NOT NULL CHECK (quantity > 0),
			expires_at TEXT NOT NULL,
			PRIMARY KEY (checkout_id, product, variant)
		);
		CREATE INDEX IF NOT EXISTS reservations_product ON reservations (product, variant);
		CREATE TABLE IF NOT EXISTS views (
			id TEXT PRIMARY KEY,
			collection TEXT NOT NULL,
			name TEXT NOT NULL,
			query TEXT NOT NULL,
			columns TEXT NOT NULL CHECK (json_valid(columns)),
			user_id TEXT,
			created_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS redirects (
			id TEXT PRIMARY KEY,
			site TEXT,
			locale TEXT,
			from_path TEXT NOT NULL,
			to_path TEXT,
			collection TEXT,
			entry_id TEXT,
			status INTEGER NOT NULL CHECK (status IN (301, 302)),
			created_by TEXT,
			created_at TEXT NOT NULL
		);
		CREATE UNIQUE INDEX IF NOT EXISTS redirects_from ON redirects (ifnull(site, ''), ifnull(locale, ''), from_path);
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
		CREATE TABLE IF NOT EXISTS locks (
			collection TEXT NOT NULL,
			entry_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			user_email TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			PRIMARY KEY (collection, entry_id)
		);
		CREATE TABLE IF NOT EXISTS comments (
			id TEXT PRIMARY KEY,
			collection TEXT NOT NULL,
			entry_id TEXT NOT NULL,
			author_id TEXT NOT NULL,
			author_email TEXT NOT NULL,
			body TEXT NOT NULL,
			task INTEGER NOT NULL,
			assignee_id TEXT,
			done_at TEXT,
			done_by TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS comments_entry ON comments (collection, entry_id);
		CREATE INDEX IF NOT EXISTS comments_tasks ON comments (assignee_id, done_at);
		CREATE TABLE IF NOT EXISTS automations (
			id TEXT PRIMARY KEY,
			definition TEXT NOT NULL CHECK (json_valid(definition)),
			created_by TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS automation_runs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			automation_id TEXT NOT NULL,
			source TEXT NOT NULL CHECK (source IN ('config', 'db')),
			trigger TEXT NOT NULL CHECK (json_valid(trigger)),
			status TEXT NOT NULL CHECK (status IN ('pending', 'success', 'failed', 'skipped')),
			step INTEGER NOT NULL,
			log TEXT NOT NULL CHECK (json_valid(log)),
			created_at TEXT NOT NULL,
			finished_at TEXT
		);
		CREATE INDEX IF NOT EXISTS automation_runs_status ON automation_runs (status, id);
		CREATE INDEX IF NOT EXISTS automation_runs_of ON automation_runs (automation_id, id);
		CREATE TABLE IF NOT EXISTS automation_schedules (
			automation_id TEXT PRIMARY KEY,
			slot TEXT NOT NULL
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
	// after the migration, because older databases lack some of these columns before it. Every list
	// filters on the site (null without sites); public lists read only published entries, newest first.
	db.exec(`
		DROP INDEX IF EXISTS entries_collection;
		DROP INDEX IF EXISTS entries_published;
	`);
	// The sort ends in the id, so each index does too, and the lists read them in either direction (a
	// descending sort breaks ties by descending id), without a temporary sort.
	ensureIndex(db, 'entries_collection_site', 'ON entries (collection, site, updated_at, id)');
	ensureIndex(db, 'entries_order', 'ON entries (collection, site, sort_order, id)');
	ensureIndex(
		db,
		'entries_published_by_site',
		'ON entries (collection, site, published_at, id) WHERE published IS NOT NULL',
	);
	// what is looked up or purged by a column that the table's own key doesn't start with
	ensureIndex(db, 'release_items_entry', 'ON release_items (collection, entry_id)');
	ensureIndex(db, 'redirects_entry', 'ON redirects (collection, entry_id)');
	// the redirects of a path are found with `IS`, which the unique index on `ifnull` can't serve
	ensureIndex(db, 'redirects_path', 'ON redirects (from_path, site, locale)');
	ensureIndex(db, 'webhook_attempts_delivery', 'ON webhook_attempts (delivery_id, id)');
	ensureIndex(db, 'webhook_deliveries_webhook', 'ON webhook_deliveries (webhook_id, id)');
	// a user's sessions are found and cascade-deleted by user_id, and expired ones are swept by expires_at
	ensureIndex(db, 'sessions_user', 'ON sessions (user_id)');
	ensureIndex(db, 'sessions_expires', 'ON sessions (expires_at)');
	ensureIndex(db, 'visitor_sessions_visitor', 'ON visitor_sessions (visitor_id)');
	ensureIndex(db, 'visitor_sessions_expires', 'ON visitor_sessions (expires_at)');
	ensureIndex(db, 'automation_runs_created', 'ON automation_runs (created_at)');
	ensureIndex(db, 'webhook_deliveries_created', 'ON webhook_deliveries (created_at)');
	// the media library, newest first
	ensureIndex(db, 'media_created', 'ON media (created_at DESC, id)');
	warnWhenSlow(db);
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
	// 0.4.6 and before had no two-factor login
	if (!userColumns.some((c) => c.name === 'totp_secret')) {
		db.exec(`
			BEGIN;
			ALTER TABLE users ADD COLUMN totp_secret TEXT;
			ALTER TABLE users ADD COLUMN totp_enabled_at TEXT;
			ALTER TABLE users ADD COLUMN totp_step INTEGER;
			ALTER TABLE users ADD COLUMN backup_codes TEXT CHECK (backup_codes IS NULL OR json_valid(backup_codes));
			COMMIT;
		`);
	}
	// 0.30 and before had no AI limits per user: null means the defaults of the settings and the config
	if (!userColumns.some((c) => c.name === 'ai'))
		db.exec('ALTER TABLE users ADD COLUMN ai TEXT CHECK (ai IS NULL OR json_valid(ai))');
	// 0.5.0 and before kept an invite's role in a column of its own; now it is the JSON `data` the app chooses
	const inviteColumns = db.prepare(`SELECT name FROM pragma_table_info('invites')`).all() as { name: string }[];
	if (inviteColumns.some((c) => c.name === 'role')) {
		db.exec(`
			BEGIN;
			ALTER TABLE invites ADD COLUMN data TEXT CHECK (data IS NULL OR json_valid(data));
			UPDATE invites SET data = json_object('role', role);
			ALTER TABLE invites DROP COLUMN role;
			COMMIT;
		`);
	}
	// visitors had no two-factor login before 1.x
	const visitorColumns = db.prepare(`SELECT name FROM pragma_table_info('visitors')`).all() as { name: string }[];
	if (!visitorColumns.some((c) => c.name === 'totp_secret')) {
		db.exec(`
			BEGIN;
			ALTER TABLE visitors ADD COLUMN totp_secret TEXT;
			ALTER TABLE visitors ADD COLUMN totp_enabled_at TEXT;
			ALTER TABLE visitors ADD COLUMN totp_step INTEGER;
			ALTER TABLE visitors ADD COLUMN backup_codes TEXT CHECK (backup_codes IS NULL OR json_valid(backup_codes));
			COMMIT;
		`);
	}
	// entries from before have no known creator, so an author can't edit them
	const entryColumns = db.prepare(`SELECT name FROM pragma_table_info('entries')`).all() as { name: string }[];
	if (!entryColumns.some((c) => c.name === 'created_by')) db.exec('ALTER TABLE entries ADD COLUMN created_by TEXT');
	// 0.4.4 and before had no workflows; no stage means the first one
	if (!entryColumns.some((c) => c.name === 'stage')) db.exec('ALTER TABLE entries ADD COLUMN stage TEXT');
	// 0.4.6 and before had no localisation: when each localized value last changed, per field and locale
	if (!entryColumns.some((c) => c.name === 'locale_changes'))
		db.exec('ALTER TABLE entries ADD COLUMN locale_changes TEXT');
	// 0.9 and before had no machine translation: which localized values still want a person's look
	for (const table of ['entries', 'trash']) {
		const has = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = 'locale_review'`).get();
		if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN locale_review TEXT`);
	}
	// 0.18 and before had no revision, which each write of the draft raises; older versions ignore it
	for (const table of ['entries', 'trash']) {
		const has = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = 'revision'`).get();
		if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`);
	}
	// 0.4.6 and before had no sites: null is the entries of a shared collection, and of every collection without `sites`
	if (!entryColumns.some((c) => c.name === 'site')) db.exec('ALTER TABLE entries ADD COLUMN site TEXT');
	// the place of an entry in an orderable collection
	if (!entryColumns.some((c) => c.name === 'sort_order')) db.exec('ALTER TABLE entries ADD COLUMN sort_order INTEGER');
	// how often an order has downloaded each file of its products (the shop's digital downloads)
	db.exec(
		`CREATE TABLE IF NOT EXISTS downloads (
			order_id TEXT NOT NULL,
			media_id TEXT NOT NULL,
			count INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (order_id, media_id)
		) WITHOUT ROWID`,
	);
	const mediaColumns = db.prepare(`SELECT name FROM pragma_table_info('media')`).all() as { name: string }[];
	if (!mediaColumns.some((c) => c.name === 'site')) db.exec('ALTER TABLE media ADD COLUMN site TEXT');
	// 1.0 and before had no visitor accounts: the visitor who sent a submission, for their data export
	const submissionColumns = db.prepare(`SELECT name FROM pragma_table_info('submissions')`).all() as { name: string }[];
	if (!submissionColumns.some((c) => c.name === 'visitor_id'))
		db.exec('ALTER TABLE submissions ADD COLUMN visitor_id TEXT');
	db.exec('CREATE INDEX IF NOT EXISTS submissions_visitor ON submissions (visitor_id)');
	// 0.9 and before had no folders or tags for files
	if (!mediaColumns.some((c) => c.name === 'folder')) db.exec('ALTER TABLE media ADD COLUMN folder TEXT');
	if (!mediaColumns.some((c) => c.name === 'tags'))
		db.exec('ALTER TABLE media ADD COLUMN tags TEXT CHECK (tags IS NULL OR json_valid(tags))');
	// 0.45 and before had no private files
	if (!mediaColumns.some((c) => c.name === 'private'))
		db.exec('ALTER TABLE media ADD COLUMN private INTEGER NOT NULL DEFAULT 0');
	const itemColumns = db.prepare(`SELECT name FROM pragma_table_info('release_items')`).all() as { name: string }[];
	if (!itemColumns.some((c) => c.name === 'skipped')) {
		db.exec('ALTER TABLE release_items ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0');
	}
	// 0.8 and before had no automations, whose deliveries go to an address of their own
	const deliveryColumns = db.prepare(`SELECT name FROM pragma_table_info('webhook_deliveries')`).all() as {
		name: string;
	}[];
	if (!deliveryColumns.some((c) => c.name === 'url')) db.exec('ALTER TABLE webhook_deliveries ADD COLUMN url TEXT');
	// 0.26 and before had no environment permission for keys; 0 means the key can't read the environment status
	const keyColumns = db.prepare(`SELECT name FROM pragma_table_info('api_keys')`).all() as { name: string }[];
	if (!keyColumns.some((c) => c.name === 'environment'))
		db.exec('ALTER TABLE api_keys ADD COLUMN environment INTEGER NOT NULL DEFAULT 0');
	// 0.38 and before had no `processing` checkouts. A CHECK can't be altered, so the table is made again from its own
	// text (with any column added since), its rows copied, and its indexes made again; foreign keys are off meanwhile,
	// or dropping it would delete the reservations that point to it
	const checkouts = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'checkouts'`).get() as
		| { sql: string }
		| undefined;
	const oldCheck = `CHECK (status IN ('pending', 'completed', 'expired', 'failed'))`;
	if (checkouts?.sql.includes(oldCheck)) {
		const indexes = db
			.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'checkouts' AND sql IS NOT NULL`)
			.all() as { sql: string }[];
		const made = checkouts.sql
			.replace(oldCheck, `CHECK (status IN ('pending', 'processing', 'completed', 'expired', 'failed'))`)
			.replace(/^CREATE TABLE (?:IF NOT EXISTS )?"?checkouts"?/, 'CREATE TABLE checkouts_new');
		db.exec('PRAGMA foreign_keys = OFF');
		try {
			db.exec('BEGIN');
			db.exec(made);
			db.exec('INSERT INTO checkouts_new SELECT * FROM checkouts');
			db.exec('DROP TABLE checkouts');
			db.exec('ALTER TABLE checkouts_new RENAME TO checkouts');
			for (const index of indexes) db.exec(index.sql);
			db.exec('COMMIT');
		} catch (e) {
			if (db.isTransaction) db.exec('ROLLBACK');
			throw e;
		} finally {
			db.exec('PRAGMA foreign_keys = ON');
		}
	}
	// 0.39 and before kept no record of what an order's stock and payment were. An order made before has no `taken`, so
	// cancelling it puts no stock back, and no `charged`, so its refunds are capped by its total and by Stripe
	const checkoutColumns = db.prepare(`SELECT name FROM pragma_table_info('checkouts')`).all() as { name: string }[];
	if (!checkoutColumns.some((c) => c.name === 'charged')) db.exec('ALTER TABLE checkouts ADD COLUMN charged INTEGER');
	if (!checkoutColumns.some((c) => c.name === 'taken'))
		db.exec('ALTER TABLE checkouts ADD COLUMN taken TEXT CHECK (taken IS NULL OR json_valid(taken))');
	if (!checkoutColumns.some((c) => c.name === 'restocked_at'))
		db.exec('ALTER TABLE checkouts ADD COLUMN restocked_at TEXT');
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
	/** JSON `{ field: { locale: isoTime } }`: when each localized value last changed; null without localisation. */
	locale_changes: string | null;
	/** `{ field: [locale] }` of the machine-translated values no person has changed. */
	locale_review: string | null;
	/** The site of an entry of a per-site collection; null for shared collections and without `sites`. */
	site: string | null;
	/** The place of an entry in an orderable collection; null in the others. */
	sort_order: number | null;
	/** Raised by each write of the draft; the ETag names it. Publishing, unpublishing and stages leave it. */
	revision: number;
}

/**
 * The id of the entry of a singleton in a site. A singleton that is per site has one entry per
 * site, so its id carries the site: `settings:shop`. Without sites, or when shared, it is the slug.
 */
export const singleId = (slug: string, site: string | null) => (site === null ? slug : `${slug}:${site}`);

/** The name of the index that keeps a field unique, or its value in one locale. */
export const uniqueIndexName = (collection: string, field: string, locale?: string, perSite = false) =>
	`uniq_${collection}_${field}${locale ? `.${locale}` : ''}${perSite ? '@site' : ''}`;

/**
 * The JSON path of a field, or of its value in one locale. Written into SQL text, as the unique
 * indexes are, so SQLite matches the two; names are checked by defineConfig.
 */
export const jsonPath = (field: string, locale?: string) => `$.${field}${locale ? `."${locale}"` : ''}`;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The localized fields of each collection, and the default locale they were stored with. */
type LocalizedRecord = { defaultLocale: string | null; fields: Record<string, string[]> };

/**
 * Makes the stored values match which fields the config localizes. A field that became localized
 * gets its old value wrapped as `{ [default]: value }`, in entries, their published copies and
 * versions; one that stopped being localized gets its default locale's value back. If that would
 * drop values in other locales, it throws and nothing changes. Runs before `syncUniqueIndexes`.
 */
export function syncLocalizedFields(db: DatabaseSync, config: Config) {
	const info = localeInfo(config);
	const wanted: Record<string, string[]> = {};
	for (const collection of config.collections) {
		const names = collection.fields.filter((f: Field) => f.localized).map((f) => f.name);
		if (names.length) wanted[collection.slug] = names;
	}
	const saved = db.prepare(`SELECT value FROM settings WHERE key = 'localized_fields'`).get() as
		| { value: string }
		| undefined;
	const before: LocalizedRecord = saved ? JSON.parse(saved.value) : { defaultLocale: null, fields: {} };
	const wrap = new Map<string, string[]>();
	const unwrap = new Map<string, string[]>();
	for (const collection of config.collections) {
		const now = wanted[collection.slug] ?? [];
		const was = before.fields[collection.slug] ?? [];
		const added = now.filter((n) => !was.includes(n));
		if (added.length) wrap.set(collection.slug, added);
	}
	for (const [slug, was] of Object.entries(before.fields)) {
		const now = wanted[slug] ?? [];
		const removed = was.filter((n) => !now.includes(n));
		if (removed.length) unwrap.set(slug, removed);
	}
	const record = JSON.stringify({
		defaultLocale: info?.defaultLocale ?? null,
		fields: wanted,
	} satisfies LocalizedRecord);
	if (!wrap.size && !unwrap.size) {
		if (!saved || saved.value !== record) {
			db.prepare(
				`INSERT INTO settings (key, value) VALUES ('localized_fields', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			).run(record);
		}
		return;
	}

	const tables: { table: string; column: string; key: string }[] = [
		{ table: 'entries', column: 'data', key: 'id' },
		{ table: 'entries', column: 'published', key: 'id' },
		{ table: 'trash', column: 'data', key: 'id' },
		{ table: 'trash', column: 'published', key: 'id' },
		{ table: 'versions', column: 'data', key: 'id' },
	];
	/** Runs `change` on every stored copy of the collection's entries that has a value. */
	const rewrite = (slug: string, change: (doc: Record<string, unknown>) => void) => {
		for (const { table, column } of tables) {
			const rows = db
				.prepare(
					table !== 'versions'
						? `SELECT rowid AS rid, ${column} AS json FROM ${table} WHERE collection = ? AND ${column} IS NOT NULL`
						: `SELECT id AS rid, ${column} AS json FROM versions WHERE collection = ?`,
				)
				.all(slug) as { rid: number; json: string }[];
			const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${table !== 'versions' ? 'rowid' : 'id'} = ?`);
			for (const row of rows) {
				const doc = JSON.parse(row.json) as Record<string, unknown>;
				const text = JSON.stringify(doc);
				change(doc);
				const next = JSON.stringify(doc);
				if (next !== text) update.run(next, row.rid);
			}
		}
	};

	db.exec('BEGIN');
	try {
		for (const [slug, names] of unwrap) {
			const keep = before.defaultLocale;
			if (keep === null) continue;
			// refuse before changing anything if a translation would be lost; old versions keep only
			// the default locale, since their translations can't be told apart from the current ones
			for (const { table, column } of tables.filter((t) => t.table !== 'versions')) {
				const rows = db
					.prepare(`SELECT ${column} AS json FROM ${table} WHERE collection = ? AND ${column} IS NOT NULL`)
					.all(slug) as { json: string }[];
				for (const row of rows) {
					const doc = JSON.parse(row.json) as Record<string, unknown>;
					for (const name of names) {
						const value = doc[name];
						const lost =
							isObject(value) && Object.entries(value).some(([code, v]) => code !== keep && v !== null && v !== '');
						if (lost) {
							throw new Error(
								`collection "${slug}": field "${name}" is no longer localized, but entries have values in other locales than "${keep}". Remove them first, or keep the field localized.`,
							);
						}
					}
				}
			}
			rewrite(slug, (doc) => {
				for (const name of names) {
					const value = doc[name];
					if (isObject(value)) doc[name] = value[keep] ?? null;
				}
			});
		}
		for (const [slug, names] of wrap) {
			const into = info!.defaultLocale;
			rewrite(slug, (doc) => {
				for (const name of names) {
					const value = doc[name];
					if (value !== undefined && value !== null) doc[name] = { [into]: value };
				}
			});
		}
		db.prepare(
			`INSERT INTO settings (key, value) VALUES ('localized_fields', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
		).run(record);
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
}

// SQLite keeps the text of the statement that made an index, with the name as it was written
const sameSql = (a: string, b: string) => a.replace(/["\s]+/g, ' ').trim() === b.replace(/["\s]+/g, ' ').trim();

/**
 * Makes an index exist with this definition. One of that name with another definition (an older version
 * made it, or the config changed) is dropped and made again, so a database upgrades by being opened.
 */
function ensureIndex(db: DatabaseSync, name: string, definition: string, unique = false) {
	const statement = `CREATE${unique ? ' UNIQUE' : ''} INDEX "${name}" ${definition}`;
	const found = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) as
		| { sql: string }
		| undefined;
	if (found && sameSql(found.sql, statement)) return;
	if (found) db.exec(`DROP INDEX "${name}"`);
	db.exec(statement);
}

/**
 * Makes the database's unique indexes match the config: one partial index on the JSON value
 * for each unique field, and none left over from fields that are no longer unique.
 */
export function syncUniqueIndexes(db: DatabaseSync, config: Config) {
	const wanted = new Map<string, { collection: string; field: string; locale?: string; perSite: boolean }>();
	for (const collection of config.collections) {
		// in a collection that is per site, a value is unique within each site
		const perSite = isPerSite(config, collection);
		for (const field of collection.fields) {
			if (!isUnique(field)) continue;
			// a localized field is unique within each locale
			for (const locale of field.localized ? localeInfo(config)!.locales : [undefined]) {
				wanted.set(uniqueIndexName(collection.slug, field.name, locale, perSite), {
					collection: collection.slug,
					field: field.name,
					locale,
					perSite,
				});
			}
		}
	}
	const existing = new Set(
		(
			db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'uniq_*'`).all() as {
				name: string;
			}[]
		).map((row) => row.name),
	);
	for (const name of existing) if (!wanted.has(name)) db.exec(`DROP INDEX "${name}"`);
	for (const [name, { collection, field, locale, perSite }] of wanted) {
		// slugs and field names are checked by defineConfig, so they are safe inside the SQL text
		try {
			ensureIndex(
				db,
				name,
				`ON entries (${perSite ? 'site, ' : ''}json_extract(data, '${jsonPath(field, locale)}')) WHERE collection = '${collection}'`,
				true,
			);
		} catch (e) {
			if (!String((e as Error).message).includes('UNIQUE')) throw e;
			throw new Error(
				`collection "${collection}": field "${field}"${locale ? ` in "${locale}"` : ''} has the same value in more than one entry${perSite ? ' of a site' : ''}, so it can't be unique. Fix those entries first.`,
			);
		}
	}
}

export const fieldIndexName = (collection: string, field: string, published: boolean) =>
	`${published ? 'idxp' : 'idx'}_${collection}_${field}`;

/**
 * Makes the database's indexes for `index: true` fields match the config: for each, one partial index
 * on the draft's value and one on the published copy's, which is what published reads filter. A tree's
 * `parent` is indexed the same way, but not by site, as the descendants of an entry are read without one.
 * A unique field has its draft's value indexed by its unique index, so it gets the published copy's only.
 */
export function syncFieldIndexes(db: DatabaseSync, config: Config) {
	const wanted = new Map<string, string>();
	for (const collection of config.collections) {
		const perSite = isPerSite(config, collection);
		for (const field of collection.fields) {
			const treeParent = field.type === 'relation' && !!field.treeParent;
			const site = perSite && !treeParent ? 'site, ' : '';
			// slugs, field names and locale codes are checked by defineConfig, so they are safe inside the SQL text
			const index = (name: string, path: string, published: boolean) =>
				wanted.set(
					fieldIndexName(collection.slug, name, published),
					published
						? `ON entries (collection, ${site}json_extract(published, '${path}'), id) WHERE published IS NOT NULL`
						: `ON entries (collection, ${site}json_extract(data, '${path}'), id)`,
				);
			if (field.index || treeParent) {
				index(field.name, jsonPath(field.name), false);
				index(field.name, jsonPath(field.name), true);
			}
			if (isUnique(field)) {
				for (const locale of field.localized ? localeInfo(config)!.locales : [undefined]) {
					index(locale ? `${field.name}.${locale}` : field.name, jsonPath(field.name, locale), true);
				}
			}
		}
	}
	const existing = new Set(
		(
			db
				.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND (name GLOB 'idx_*' OR name GLOB 'idxp_*')`)
				.all() as { name: string }[]
		).map((row) => row.name),
	);
	for (const name of existing) if (!wanted.has(name)) db.exec(`DROP INDEX "${name}"`);
	for (const [name, on] of wanted) ensureIndex(db, name, on);
}

/**
 * Makes the stored sites match the config. A collection that becomes per site has its entries
 * (and a singleton its id, `settings` → `settings:<default site>`) moved to the default site; one
 * that becomes shared goes back, if all its entries are in one site, else the server refuses to
 * start. It also refuses when entries or files belong to a site that is no longer in the config.
 * Runs before `syncUniqueIndexes`.
 */
export function syncSites(db: DatabaseSync, config: Config) {
	const info = siteInfo(config);
	const perSite = config.collections.filter((c) => isPerSite(config, c));
	const saved = db.prepare(`SELECT value FROM settings WHERE key = 'sites'`).get() as { value: string } | undefined;
	const before: { perSite: string[] } = saved ? JSON.parse(saved.value) : { perSite: [] };
	const record = JSON.stringify({ perSite: perSite.map((c) => c.slug) });

	db.exec('BEGIN');
	try {
		const renameId = (slug: string, from: string, to: string) => {
			db.prepare('UPDATE entries SET id = ? WHERE collection = ? AND id = ?').run(to, slug, from);
			// all that names the entry by its id, except the audit log, which says what it was called then
			for (const table of ['versions', 'schedules', 'release_items', 'comments', 'locks', 'redirects']) {
				db.prepare(`UPDATE ${table} SET entry_id = ? WHERE collection = ? AND entry_id = ?`).run(to, slug, from);
			}
			// this runs before the triggers that keep entry_refs exist
			markEntriesChanged(db);
		};
		for (const collection of perSite) {
			if (before.perSite.includes(collection.slug)) continue;
			// the entries so far belong to the first site
			for (const table of ['entries', 'trash']) {
				db.prepare(`UPDATE ${table} SET site = ? WHERE collection = ? AND site IS NULL`).run(
					info!.defaultSite,
					collection.slug,
				);
			}
			if (collection.single) renameId(collection.slug, collection.slug, singleId(collection.slug, info!.defaultSite));
		}
		for (const collection of config.collections) {
			if (!before.perSite.includes(collection.slug) || isPerSite(config, collection)) continue;
			const used = (
				db
					.prepare(
						'SELECT site FROM entries WHERE collection = ?1 AND site IS NOT NULL UNION SELECT site FROM trash WHERE collection = ?1 AND site IS NOT NULL',
					)
					.all(collection.slug) as { site: string }[]
			).map((row) => row.site);
			if (used.length > 1) {
				throw new Error(
					`collection "${collection.slug}" is no longer per site, but has entries in ${used.join(', ')}. Delete the entries of all but one site first, or keep it per site.`,
				);
			}
			for (const table of ['entries', 'trash'])
				db.prepare(`UPDATE ${table} SET site = NULL WHERE collection = ?`).run(collection.slug);
			if (collection.single && used.length)
				renameId(collection.slug, singleId(collection.slug, used[0]), collection.slug);
		}
		// without sites, files are all shared
		if (!info) db.prepare('UPDATE media SET site = NULL WHERE site IS NOT NULL').run();
		const names = new Set(info?.sites.map((s) => s.name));
		for (const table of ['entries', 'trash', 'media']) {
			const rows = db
				.prepare(`SELECT site, count(*) AS n FROM ${table} WHERE site IS NOT NULL GROUP BY site`)
				.all() as {
				site: string;
				n: number;
			}[];
			const gone = rows.find((row) => !names.has(row.site));
			if (gone) {
				throw new Error(
					`site "${gone.site}" is not in the config, but ${gone.n} ${table === 'media' ? 'files' : table === 'trash' ? 'entries in the trash' : 'entries'} still belong to it. Add the site back, or delete those first.`,
				);
			}
		}
		db.prepare(
			`INSERT INTO settings (key, value) VALUES ('sites', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
		).run(record);
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
}
