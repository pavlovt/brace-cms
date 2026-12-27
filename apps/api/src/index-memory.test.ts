import { defineConfig } from '@brace-cms/schema';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { batchSize, openDb } from './db.ts';

// `node:sqlite` keeps every value it hands to a function of ours until the statement ends, so one statement over all
// entries holds all of their content in memory: with a million of them the server ran out of it and didn't start.
it('builds the search index and the references a batch at a time', async () => {
	const db = openDb(':memory:');
	const insert = db.prepare(
		"INSERT INTO entries (id, collection, data, created_at, updated_at) VALUES (?, 'posts', ?, '2026', '2026')",
	);
	const count = batchSize * 2 + 10;
	// the entries that are gone leave gaps between the rows
	for (let i = 0; i < count * 2; i++) insert.run(`p${i}`, JSON.stringify({ title: `word ${i}`, next: 'p1' }));
	db.exec('DELETE FROM entries WHERE rowid % 2');

	const calls = new Map<string, number[]>();
	const define = db.function.bind(db) as (name: string, run: (...args: never[]) => unknown) => void;
	let sinceStatement = 0;
	(db.function as unknown) = (name: string, run: (...args: never[]) => unknown) => {
		const counted = (...args: never[]) => {
			sinceStatement++;
			return run(...args);
		};
		// SQLite is told the number of arguments from here
		define(name, Object.defineProperty(counted, 'length', { value: run.length }));
	};
	const note = <T>(sql: string, run: () => T): T => {
		sinceStatement = 0;
		const result = run();
		const table = /^\s*INSERT (?:OR IGNORE )?INTO (?:main\.)?(entries_search|entry_refs)/.exec(sql)?.[1];
		if (table && sinceStatement) calls.set(table, [...(calls.get(table) ?? []), sinceStatement]);
		return result;
	};
	const exec = db.exec.bind(db);
	db.exec = (sql) => note(sql, () => exec(sql));
	const prepare = db.prepare.bind(db);
	db.prepare = (sql) => {
		const statement = prepare(sql);
		const run = statement.run.bind(statement) as (...args: unknown[]) => unknown;
		(statement.run as unknown) = (...args: unknown[]) => note(sql, () => run(...args));
		return statement;
	};
	await createApp({
		config: defineConfig({
			collections: [
				{
					slug: 'posts',
					fields: [
						{ name: 'title', type: 'text' },
						{ name: 'next', type: 'relation', to: 'posts' },
					],
				},
			],
		}),
		db,
	});

	// the index asks once for the draft and once for the published copy
	expect(calls.get('entries_search')).toEqual([batchSize * 2, batchSize * 2, 20]);
	expect(calls.get('entry_refs')).toEqual([batchSize, batchSize, 10]);
	const total = (table: string) => (prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
	expect(total('entries_search')).toBe(count);
	expect(total('entry_refs')).toBe(count);
});
