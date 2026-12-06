import { describe, expect, it } from 'vitest';
import { defineConfig, type Field } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const fields: Field[] = [
	{ name: 'title', type: 'text' },
	{ name: 'category', type: 'select', options: [{ value: 'news' }, { value: 'blog' }], index: true },
	{ name: 'rating', type: 'number', index: true },
];
const config = defineConfig({ collections: [{ slug: 'posts', fields }] });

/** Runs requests and returns SQLite's plan for each query on the entries table. */
async function plans(run: (call: (path: string, init?: RequestInit) => Response | Promise<Response>) => Promise<unknown>, cfg = config) {
	const db = openDb(':memory:');
	const queries: { sql: string; args: unknown[] }[] = [];
	const prepare = db.prepare.bind(db);
	let watching = false;
	db.prepare = (sql: string) => {
		const statement = prepare(sql);
		for (const method of ['get', 'all'] as const) {
			const original = statement[method].bind(statement);
			(statement[method] as unknown) = (...args: unknown[]) => {
				if (watching && /FROM entries\b/.test(sql)) queries.push({ sql, args });
				return (original as (...a: unknown[]) => unknown)(...args);
			};
		}
		return statement;
	};
	const app = createApp({ config: cfg, db });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await setup.json()) as { token: string };
	const call = (path: string, init: RequestInit = {}) =>
		app.request(path, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers } });
	for (const rating of [1, 2, 3]) await call('/api/posts?publish=1', { method: 'POST', body: JSON.stringify({ title: `Post ${rating}`, category: 'news', rating }) });
	queries.length = 0;
	watching = true;
	await run(call);
	return {
		db,
		plans: queries.map(({ sql, args }) =>
			(prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])) as { detail: string }[]).map((row) => row.detail).join('; '),
		),
	};
}

describe('indexes from the config', () => {
	it('makes a draft and a published index for each indexed field, and no others', async () => {
		const { db } = await plans(async () => {});
		const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'idx*'`).all() as { name: string }[]).map((r) => r.name).sort();
		expect(names).toEqual(['idx_posts_category', 'idx_posts_rating', 'idxp_posts_category', 'idxp_posts_rating']);
	});

	it('drops the indexes of a field that stops asking for one', () => {
		const db = openDb(':memory:');
		createApp({ config, db });
		createApp({ config: defineConfig({ collections: [{ slug: 'posts', fields: fields.map((f): Field => (f.name === 'category' ? { ...f, index: false } : f)) }] }), db });
		const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'idx*'`).all() as { name: string }[]).map((r) => r.name).sort();
		expect(names).toEqual(['idx_posts_rating', 'idxp_posts_rating']);
	});

	it('filters and sorts published entries through the published index', async () => {
		const { plans: found } = await plans(async (call) => {
			expect((await call('/api/posts?where[rating][gte]=2&sort=rating')).status).toBe(200);
		});
		expect(found.length).toBeGreaterThan(0);
		expect(found.some((plan) => plan.includes('idxp_posts_rating'))).toBe(true);
		expect(found.some((plan) => plan.includes('SCAN entries'))).toBe(false);
	});

	it('filters drafts through the draft index', async () => {
		const { plans: found } = await plans(async (call) => {
			expect((await call('/api/posts?draft=1&where[rating][eq]=2')).status).toBe(200);
		});
		expect(found.some((plan) => plan.includes('idx_posts_rating'))).toBe(true);
	});

	it('refuses an index on a field it cannot work for', () => {
		expect(() => defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'body', type: 'richText', index: true }] }] })).toThrow("can't be indexed");
		expect(() =>
			defineConfig({ localization: { locales: ['en', 'bg'] }, collections: [{ slug: 'posts', fields: [{ name: 't', type: 'text', localized: true, index: true }] }] }),
		).toThrow("can't be indexed");
	});
});

describe('durability', () => {
	it('uses synchronous NORMAL unless asked for FULL', () => {
		const pragma = (db: ReturnType<typeof openDb>) => (db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous;
		expect(pragma(openDb(':memory:'))).toBe(1);
		expect(pragma(openDb(':memory:', { synchronous: 'full' }))).toBe(2);
	});

	it('waits for a busy database instead of failing at once', () => {
		expect((openDb(':memory:').prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
	});
});
