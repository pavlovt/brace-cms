/** What can be bound to a statement. Never a boolean: better-sqlite3 refuses those. */
export type SqlValue = string | number | bigint | null | Uint8Array;

/** The part of a SQLite connection the library uses. `node:sqlite` and better-sqlite3 both fit. */
export type Db = {
	prepare(sql: string): {
		run(...params: SqlValue[]): { changes: number | bigint };
		get(...params: SqlValue[]): unknown;
		all(...params: SqlValue[]): unknown[];
	};
	exec(sql: string): void;
};

/**
 * One kind of account and where its rows live: the tables, the column that points from a passkey to its
 * account, the subject name in `auth_tokens` and `identities`, and how its audit events are named.
 */
export type Realm = {
	accounts: string;
	sessions: string;
	passkeys: string;
	idColumn: string;
	subject: string;
	event: { prefix: string; realm: string };
};

/** The admin users of brace-cms. */
export const userRealm: Realm = {
	accounts: 'users',
	sessions: 'sessions',
	passkeys: 'passkeys',
	idColumn: 'user_id',
	subject: 'user',
	event: { prefix: 'auth', realm: 'users' },
};
