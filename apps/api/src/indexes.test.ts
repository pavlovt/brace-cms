import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
async function plans(
	run: (call: (path: string, init?: RequestInit) => Response | Promise<Response>) => Promise<unknown>,
	cfg = config,
) {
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
	const app = await createApp({ config: cfg, db });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await setup.json()) as { token: string };
	const call = (path: string, init: RequestInit = {}) =>
		app.request(path, {
			...init,
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
		});
	for (const rating of [1, 2, 3])
		await call('/api/posts?publish=1', {
			method: 'POST',
			body: JSON.stringify({ title: `Post ${rating}`, category: 'news', rating }),
		});
	queries.length = 0;
	watching = true;
	await run(call);
	return {
		db,
		plans: queries.map(({ sql, args }) =>
			(prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])) as { detail: string }[])
				.map((row) => row.detail)
				.join('; '),
		),
	};
}

describe('indexes from the config', () => {
	it('makes a draft and a published index for each indexed field, and no others', async () => {
		const { db } = await plans(async () => {});
		const names = (
			db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'idx*'`).all() as { name: string }[]
		)
			.map((r) => r.name)
			.sort();
		expect(names).toEqual(['idx_posts_category', 'idx_posts_rating', 'idxp_posts_category', 'idxp_posts_rating']);
	});

	it('drops the indexes of a field that stops asking for one', async () => {
		const db = openDb(':memory:');
		await createApp({ config, db });
		await createApp({
			config: defineConfig({
				collections: [
					{ slug: 'posts', fields: fields.map((f): Field => (f.name === 'category' ? { ...f, index: false } : f)) },
				],
			}),
			db,
		});
		const names = (
			db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'idx*'`).all() as { name: string }[]
		)
			.map((r) => r.name)
			.sort();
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
		expect(() =>
			defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'body', type: 'richText', index: true }] }] }),
		).toThrow("can't be indexed");
		expect(() =>
			defineConfig({
				localization: { locales: ['en', 'bg'] },
				collections: [{ slug: 'posts', fields: [{ name: 't', type: 'text', localized: true, index: true }] }],
			}),
		).toThrow("can't be indexed");
	});
});

describe('indexes for lookups', () => {
	const planOf = (db: ReturnType<typeof openDb>, sql: string, ...args: (string | number)[]) =>
		(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((row) => row.detail).join('; ');
	const sqlOf = (db: ReturnType<typeof openDb>, name: string) =>
		(
			db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) as
				| { sql: string }
				| undefined
		)?.sql;
	const withSlug = defineConfig({
		collections: [{ slug: 'posts', useAsTitle: 'title', fields: [...fields, { name: 'slug', type: 'slug' }] }],
	});

	it('lists in order, newest first or by a field in either direction, without a temporary sort', async () => {
		const { plans: found } = await plans(async (call) => {
			for (const path of [
				'/api/posts',
				'/api/posts?sort=-rating',
				'/api/posts?sort=rating',
				'/api/posts?draft=1',
				'/api/posts?draft=1&sort=-rating',
			]) {
				expect((await call(path)).status).toBe(200);
			}
		});
		expect(found.length).toBeGreaterThan(0);
		for (const plan of found) expect(plan).not.toContain('TEMP B-TREE');
	});

	it('lists an orderable collection in its order without a temporary sort', async () => {
		const orderable = defineConfig({ collections: [{ slug: 'posts', orderable: true, fields }] });
		const { plans: found } = await plans(async (call) => {
			expect((await call('/api/posts?draft=1')).status).toBe(200);
		}, orderable);
		expect(found.length).toBeGreaterThan(0);
		for (const plan of found) {
			expect(plan).toContain('entries_order');
			expect(plan).not.toContain('TEMP B-TREE');
		}
	});

	it('pages in a descending order from a cursor, ties by id', async () => {
		const pages: string[][] = [];
		await plans(async (call) => {
			let after = '';
			for (let i = 0; i < 3; i++) {
				const res = (await (await call(`/api/posts?sort=-rating&limit=2${after}`)).json()) as {
					docs: { title: string }[];
					next: string | null;
				};
				pages.push(res.docs.map((d) => d.title));
				if (!res.next) break;
				after = `&after=${res.next}`;
			}
		});
		expect(pages).toEqual([['Post 3', 'Post 2'], ['Post 1']]);
	});

	it('starts at the cursor, in both directions, and not at the front of the list', async () => {
		const { plans: found } = await plans(async (call) => {
			for (const sort of ['rating', '-rating', 'publishedAt', '-publishedAt']) {
				const first = (await (await call(`/api/posts?sort=${sort}&limit=1&total=0`)).json()) as { next: string };
				const second = await call(`/api/posts?sort=${sort}&limit=1&total=0&after=${first.next}`);
				expect(((await second.json()) as { docs: unknown[] }).docs.length).toBe(1);
			}
		});
		// the page and then the one after it, for each sort
		const after = found.filter((_, i) => i % 2);
		expect(after.length).toBe(4);
		for (const plan of after) {
			expect(plan).toMatch(/SEARCH entries USING INDEX \w+ \(collection=\? AND (site=\? AND )?\S+[<>]\?\)/);
			expect(plan).not.toContain('TEMP B-TREE');
		}
	});

	it('finds the newest entries of the dashboard without reading the rest', async () => {
		const several = defineConfig({
			collections: [
				{ slug: 'posts', fields },
				{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] },
			],
		});
		const { plans: found } = await plans(async (call) => {
			expect((await call('/api/dashboard')).status).toBe(200);
		}, several);
		expect(found.length).toBeGreaterThan(0);
		for (const plan of found) {
			expect(plan).not.toContain('SCAN entries');
			expect(plan).not.toContain('TEMP B-TREE');
		}
	});

	it('finds a published entry by its slug through an index', async () => {
		const { plans: found } = await plans(async (call) => {
			expect((await call('/api/posts?where[slug][eq]=post-1')).status).toBe(200);
		}, withSlug);
		expect(found.length).toBeGreaterThan(0);
		expect(found.some((plan) => plan.includes('idxp_posts_slug'))).toBe(true);
		expect(found.some((plan) => plan.includes('SCAN entries'))).toBe(false);
	});

	it('indexes the published copy of each locale of a unique localized field', async () => {
		const db = openDb(':memory:');
		await createApp({
			config: defineConfig({
				localization: { locales: ['en', 'bg'] },
				collections: [
					{
						slug: 'posts',
						useAsTitle: 'title',
						fields: [
							{ name: 'title', type: 'text', localized: true },
							{ name: 'slug', type: 'slug', localized: true },
						],
					},
				],
			}),
			db,
		});
		const names = (
			db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'idxp_*'`).all() as {
				name: string;
			}[]
		)
			.map((r) => r.name)
			.sort();
		expect(names).toEqual(['idxp_posts_slug.bg', 'idxp_posts_slug.en']);
		expect(
			planOf(
				db,
				`SELECT id FROM entries WHERE collection = ? AND site IS ? AND published IS NOT NULL AND json_extract(published, '$.slug."bg"') = ?`,
				'posts',
				'main',
				'x',
			),
		).toContain('idxp_posts_slug.bg');
	});

	it('indexes the parent of a tree, in the draft and the published copy', async () => {
		const tree = defineConfig({
			collections: [
				{ slug: 'posts', tree: true, useAsTitle: 'title', fields: [...fields, { name: 'slug', type: 'slug' }] },
			],
		});
		const { db, plans: found } = await plans(async (call) => {
			expect((await call('/api/posts?where[parent][eq]=none')).status).toBe(200);
			expect((await call('/api/posts?draft=1&where[parent][eq]=none')).status).toBe(200);
		}, tree);
		expect(found.some((plan) => plan.includes('idxp_posts_parent'))).toBe(true);
		expect(found.some((plan) => plan.includes('idx_posts_parent'))).toBe(true);
		expect(found.some((plan) => plan.includes('SCAN entries'))).toBe(false);
		// the descendants of an entry, as the redirects look them up, whatever its site
		const down = planOf(
			db,
			`WITH RECURSIVE down (id) AS (SELECT ? UNION SELECT entries.id FROM entries JOIN down ON json_extract(entries.published, '$.parent') = down.id WHERE entries.collection = ? AND entries.published IS NOT NULL) SELECT id FROM down`,
			'a',
			'posts',
		);
		expect(down).toContain('idxp_posts_parent');
	});

	it('serves the lookups and purges of the other tables through an index', () => {
		const db = openDb(':memory:');
		const lookups: [string, string, ...(string | number)[]][] = [
			['release_items_entry', 'SELECT 1 FROM release_items WHERE collection = ? AND entry_id = ?', 'posts', 'a'],
			['release_items_entry', 'DELETE FROM release_items WHERE collection = ? AND entry_id = ?', 'posts', 'a'],
			['redirects_entry', 'DELETE FROM redirects WHERE collection = ? AND entry_id = ?', 'posts', 'a'],
			[
				'redirects_path',
				'DELETE FROM redirects WHERE entry_id IS NOT NULL AND site IS ? AND locale IS ? AND from_path = ?',
				'main',
				'en',
				'/a',
			],
			[
				'redirects_path',
				'SELECT 1 FROM redirects WHERE entry_id IS NULL AND site IS ? AND locale IS ? AND from_path = ?',
				'main',
				'en',
				'/a',
			],
			['webhook_attempts_delivery', 'SELECT at FROM webhook_attempts WHERE delivery_id = ? ORDER BY id', 1],
			[
				'webhook_attempts_delivery',
				'DELETE FROM webhook_attempts WHERE delivery_id IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ?)',
				'w',
			],
			['webhook_deliveries_webhook', 'DELETE FROM webhook_deliveries WHERE webhook_id = ?', 'w'],
			[
				'webhook_deliveries_webhook',
				'SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 50',
				'w',
			],
			['visitor_sessions_visitor', 'DELETE FROM visitor_sessions WHERE visitor_id = ?', 'v'],
			['visitor_sessions_visitor', 'DELETE FROM visitor_sessions WHERE visitor_id = ? AND token_hash != ?', 'v', 't'],
			['visitor_sessions_expires', 'DELETE FROM visitor_sessions WHERE expires_at <= ?', 'now'],
			['sessions_user', 'DELETE FROM sessions WHERE user_id = ?', 'u'],
			['sessions_expires', 'DELETE FROM sessions WHERE expires_at <= ?', 'now'],
			[
				'webhook_deliveries_created',
				"SELECT id FROM webhook_deliveries WHERE status != 'pending' AND created_at < ? LIMIT 500",
				'then',
			],
			[
				'media_created',
				'SELECT * FROM media WHERE (site IS NULL OR site = ?) AND private = 0 ORDER BY created_at DESC, id LIMIT 40',
				'main',
			],
			[
				'automation_runs_created',
				"DELETE FROM automation_runs WHERE id IN (SELECT id FROM automation_runs WHERE status != 'pending' AND created_at < ? LIMIT 100)",
				'then',
			],
		];
		for (const [index, sql, ...args] of lookups) {
			const plan = planOf(db, sql, ...args);
			expect(plan, sql).toMatch(new RegExp(`USING (COVERING )?INDEX ${index}\\b`));
			expect(plan, sql).not.toContain('TEMP B-TREE');
			expect(plan, sql).not.toMatch(
				/SCAN (release_items|redirects|webhook_attempts|webhook_deliveries|sessions|visitor_sessions|automation_runs)\b/,
			);
		}
	});

	it('replaces an index whose definition changed, when the database is opened and when the config is read', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-indexes-'));
		const file = join(dir, 'cms.db');
		try {
			const first = openDb(file);
			await createApp({ config, db: first });
			// the definitions an older version made, or a changed config left behind
			first.exec(`
				DROP INDEX entries_order;
				CREATE INDEX IF NOT EXISTS entries_order ON entries (collection, site, sort_order, id);
				DROP INDEX entries_published_by_site;
				CREATE INDEX entries_published_by_site ON entries (collection, site, published_at) WHERE published IS NOT NULL;
				DROP INDEX entries_collection_site;
				CREATE INDEX entries_collection_site ON entries (collection, site, updated_at);
				DROP INDEX idxp_posts_rating;
				CREATE INDEX idxp_posts_rating ON entries (collection, json_extract(published, '$.rating')) WHERE published IS NOT NULL;
				DROP INDEX idx_posts_rating;
				CREATE INDEX idx_posts_rating ON entries (collection, json_extract(data, '$.score'), id);
			`);
			const wanted = sqlOf(first, 'idxp_posts_category')!;
			expect(sqlOf(first, 'idxp_posts_rating')).not.toBe(wanted.replace('category', 'rating'));
			const rootOf = (d: typeof first, name: string) =>
				d.prepare(`SELECT rootpage FROM sqlite_master WHERE name = ?`).get(name);
			const order = rootOf(first, 'entries_order');
			first.close();

			const db = openDb(file);
			expect(sqlOf(db, 'entries_published_by_site')).toContain('published_at, id)');
			expect(sqlOf(db, 'entries_collection_site')).toContain('updated_at, id)');
			// one the way an older version wrote it, with the definition still right, is not rebuilt
			expect(rootOf(db, 'entries_order')).toEqual(order);
			// the indexes of the config are made when the app reads it
			await createApp({ config, db });
			expect(sqlOf(db, 'idxp_posts_rating')).toBe(wanted.replace(/category/g, 'rating'));
			expect(sqlOf(db, 'idx_posts_rating')).toContain('$.rating');
			// and an index that is right is left alone
			const before = db.prepare(`SELECT rootpage FROM sqlite_master WHERE name = 'idx_posts_rating'`).get();
			await createApp({ config, db });
			expect(db.prepare(`SELECT rootpage FROM sqlite_master WHERE name = 'idx_posts_rating'`).get()).toEqual(before);
			db.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('replaces a unique index whose definition changed', async () => {
		const db = openDb(':memory:');
		await createApp({ config: withSlug, db });
		db.exec(
			`DROP INDEX uniq_posts_slug; CREATE UNIQUE INDEX uniq_posts_slug ON entries (json_extract(data, '$.slug'))`,
		);
		await createApp({ config: withSlug, db });
		expect(sqlOf(db, 'uniq_posts_slug')).toContain(`WHERE collection = 'posts'`);
	});
});

describe('durability', () => {
	it('uses synchronous NORMAL unless asked for FULL', () => {
		const pragma = (db: ReturnType<typeof openDb>) =>
			(db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous;
		expect(pragma(openDb(':memory:'))).toBe(1);
		expect(pragma(openDb(':memory:', { synchronous: 'full' }))).toBe(2);
	});

	it('waits for a busy database instead of failing at once', () => {
		expect((openDb(':memory:').prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
	});
});
