// The server of one variant, in a process of its own: the application of BENCH_VARIANT on a database file, as
// `src/server.ts` starts it. It answers the measuring process over the channel between them (`load/probe.ts`).
//
// BENCH_SEED=<posts>  makes the database first, and ends when the application has made its indexes
// BENCH_SIZE=<posts>  the posts in the database, which say what the writes will change
// BENCH_LIST=1        remembers the statements of each request, with their time and query plan
import type { Server } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { serveProbe } from '../load/probe.js';
import { model } from './config.ts';
import { changedBy, requestsOf } from './requests.ts';
import { seed } from './seed.ts';
import type { Statement } from './report.ts';

const { BENCH_VARIANT = '', BENCH_DB = '', BENCH_PORT = '0', BENCH_SEED, BENCH_START = '1' } = process.env;
const { BENCH_SIZE = '0', BENCH_LIST } = process.env;
/** What `variant-entry.ts` takes from the application of the variant. */
type Entry = Pick<typeof import('../../src/index.ts'), 'createApp' | 'openDb'> &
	Pick<typeof import('@brace-cms/schema'), 'defineConfig'> &
	Pick<typeof import('@hono/node-server'), 'serve'>;
const { createApp, defineConfig, openDb, serve } = (await import(
	pathToFileURL(join(BENCH_VARIANT, 'apps/api/entry.ts')).href
)) as Entry;

let statements = 0;
let listed: Statement[] | undefined;
const explained = new Map<string, string[]>();

// Counted on the prototype, below everything the application wraps around a statement.
for (const method of ['get', 'all', 'run', 'iterate'] as const) {
	const original = StatementSync.prototype[method] as (...args: unknown[]) => unknown;
	StatementSync.prototype[method] = function (this: StatementSync, ...args: unknown[]) {
		statements++;
		if (!listed) return original.apply(this, args);
		const began = performance.now();
		const result = original.apply(this, args);
		listed.push({ sql: this.sourceSQL.replace(/\s+/g, ' ').trim(), ms: performance.now() - began, plan: [] });
		return result;
	} as never;
}
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
	statements++;
	return exec.call(this, sql);
};

const db = openDb(BENCH_DB);
if (BENCH_SEED) {
	// nobody reads the file yet, and it is thrown away when this fails
	db.exec(
		'PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA cache_size = -1000000; PRAGMA temp_store = MEMORY',
	);
	seed(db, Number(BENCH_SEED), Number(BENCH_START), console.log);
}

/** Whoever the CMS wants to call, a webhook or another service, answers at once, and nothing leaves the machine. */
const nobody = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
const began = performance.now();
const app = await createApp({
	config: defineConfig(model),
	db,
	webhookFetch: nobody,
	embedFetch: nobody,
	env: {},
});
if (BENCH_SEED) {
	console.log(`  the indexes of the application: ${Math.round((performance.now() - began) / 1000)} s`);
	db.exec('PRAGMA journal_mode = WAL');
	db.close();
	process.exit(0);
}

// an admin and a key of this variant's own: brace-auth stores them its own way in each version
const person = { email: 'bench@example.test', password: 'bench-password-1' };
const send = async (path: string, body: unknown, token?: string) => {
	const answer = await app.request(path, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
		body: JSON.stringify(body),
	});
	if (!answer.ok) throw new Error(`${path} answered ${answer.status}: ${await answer.text()}`);
	return (await answer.json()) as { token: string; key: string };
};
const people = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
const { token: session } = await send(people.n ? '/api/auth/login' : '/api/auth/setup', person);
const { key } = await send('/api/keys', { name: 'bench', access: 'write' }, session);

/** The tables that writes add rows to, and the newest row of each before the first request. */
const grows = ['entries', 'versions', 'webhook_deliveries', 'webhook_attempts', 'automation_runs', 'audit_log'];
const last = (table: string) =>
	(db.prepare(`SELECT coalesce(max(rowid), 0) AS id FROM ${table}`).get() as { id: number }).id;
const before = grows.map((table) => [table, last(table)] as const);

/** The posts that the writes change, with their versions, of which a write drops the oldest. */
const changed = JSON.stringify(changedBy(requestsOf(Number(BENCH_SIZE), { session, key })));
const kept = (['entries', 'versions'] as const).map((table) => {
	const id = table === 'entries' ? 'id' : 'entry_id';
	db.prepare(
		`CREATE TEMP TABLE kept_${table} AS SELECT rowid AS kept_row, * FROM main.${table}
		 WHERE collection = 'posts' AND ${id} IN (SELECT value FROM json_each(?))`,
	).run(changed);
	db.exec(`CREATE UNIQUE INDEX temp.kept_${table}_row ON kept_${table} (kept_row)`);
	const columns = (db.prepare(`PRAGMA main.table_info(${table})`).all() as { name: string }[]).map((one) => one.name);
	return { table, columns };
});

/** Puts back what a write has changed or dropped. The triggers of the CMS bring its search and references along. */
function restore() {
	for (const { table, columns } of kept) {
		const of = (name: string) => columns.map((column) => `${name}.${column}`).join(', ');
		db.exec(`UPDATE main.${table} SET ${columns.map((column) => `${column} = kept.${column}`).join(', ')}
			FROM temp.kept_${table} AS kept WHERE ${table}.rowid = kept.kept_row AND (${of(table)}) IS NOT (${of('kept')})`);
		db.exec(`INSERT INTO main.${table} (rowid, ${columns.join(', ')}) SELECT kept_row, ${of('kept')}
			FROM temp.kept_${table} AS kept WHERE kept_row NOT IN (SELECT rowid FROM main.${table})`);
	}
}

const plansOf = (list: Statement[]) =>
	list.map((statement) => {
		let plan = explained.get(statement.sql);
		if (!plan) {
			try {
				plan = (db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all() as { detail: string }[]).map(
					(row) => row.detail,
				);
			} catch {
				plan = []; // not a statement that can be explained, such as an insert into a virtual table
			}
			explained.set(statement.sql, plan);
		}
		return { ...statement, plan };
	});

const server = serve({ fetch: app.fetch, port: Number(BENCH_PORT), hostname: '127.0.0.1' }, ({ port }) => {
	// Node closes a connection that was idle for five seconds. A slow statement holds up the process for longer than
	// that when many wait for it, and Node then closes connections whose next request has already arrived
	(server as Server).keepAliveTimeout = 120_000;
	if (BENCH_LIST) listed = [];
	serveProbe({
		url: `http://127.0.0.1:${port}`,
		stop: () =>
			new Promise<void>((resolve) => {
				server.close(() => {
					db.close();
					resolve();
				});
				(server as { closeAllConnections?: () => void }).closeAllConnections?.();
			}),
		counters: () => ({ statements }),
		answers: {
			tokens: () => ({ session, key }),
			/** What ran since the last time this was asked. */
			statements() {
				const found = listed ?? [];
				listed = undefined;
				const answer = plansOf(found);
				if (BENCH_LIST) listed = [];
				return answer;
			},
			/** Undoes what the requests have written, so that every round meets the same tables. */
			reset() {
				db.exec('BEGIN IMMEDIATE');
				for (const [table, id] of before) db.prepare(`DELETE FROM ${table} WHERE rowid > ?`).run(id);
				restore();
				db.exec('COMMIT');
				db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
			},
		},
	});
});
