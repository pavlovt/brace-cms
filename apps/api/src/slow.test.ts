import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createTrash } from './trash.ts';

afterEach(() => vi.restoreAllMocks());

/** Makes every reading of the clock `step` ms later than the one before. */
const slowClock = (step: number) => {
	let now = 0;
	vi.spyOn(performance, 'now').mockImplementation(() => (now += step));
};

describe('work that takes long', () => {
	it('warns about a slow request, with its method and path', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const app = await createApp({ config: defineConfig({ collections: [] }), db: openDb(':memory:') });
		await app.request('/api/health');
		expect(warn).not.toHaveBeenCalled();
		slowClock(150);
		await app.request('/api/health?secret=1');
		expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^brace-cms: GET \/api\/health took \d+ ms$/));
	});

	it('warns about a slow statement, with its SQL', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const db = openDb(':memory:');
		db.prepare('SELECT 1').get();
		expect(warn).not.toHaveBeenCalled();
		slowClock(60);
		db.prepare('SELECT   1  AS one').get();
		expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^brace-cms: a statement took \d+ ms: SELECT 1 AS one$/));
	});

	it('clears the trash in batches, with a turn for others in between', async () => {
		const db = openDb(':memory:');
		const insert = db.prepare(
			"INSERT INTO trash (id, collection, data, created_at, updated_at, deleted_at) VALUES (?, 'posts', '{}', '2020-01-01', '2020-01-01', '2020-01-01')",
		);
		for (let i = 0; i < 1200; i++) insert.run(`p${i}`);
		const left = () => (db.prepare('SELECT count(*) AS n FROM trash').get() as { n: number }).n;
		createTrash(db).purge();
		expect(left()).toBe(700);
		await new Promise((resolve) => setImmediate(resolve));
		expect(left()).toBe(200);
		await new Promise((resolve) => setImmediate(resolve));
		expect(left()).toBe(0);
	});
});
