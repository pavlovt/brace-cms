import { describe, expect, it } from 'vitest';
import { defineConfig, withSystemCollections } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { exportData, importData } from './transfer.ts';

const config = defineConfig({
	sites: [{ name: 'main' }, { name: 'shop' }],
	collections: [
		{ slug: 'authors', shared: true, fields: [{ name: 'name', type: 'text', required: true }] },
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'slug' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{ name: 'cover', type: 'upload' },
			],
		},
		{ slug: 'settings', single: true, fields: [{ name: 'name', type: 'text' }] },
	],
});

const seed = {
	entries: [
		{ collection: 'posts', data: { title: 'Hello there', author: 'ana' }, published: true },
		{ collection: 'authors', id: 'ana', data: { name: 'Ana' } },
		{ collection: 'settings', site: 'shop', data: { name: 'Shop' } },
	],
};

const rows = (db: ReturnType<typeof openDb>) =>
	db.prepare('SELECT id, collection, site, data, published FROM entries ORDER BY collection, id').all();

describe('import and export', () => {
	it('writes a hand-written seed file, in any order', async () => {
		const db = openDb(':memory:');
		expect(importData(db, config, seed)).toEqual({ created: 3, updated: 0, problems: [] });
		const post = db.prepare("SELECT * FROM entries WHERE collection = 'posts'").get() as {
			data: string;
			published: string;
			site: string;
		};
		expect(JSON.parse(post.published)).toEqual({ title: 'Hello there', slug: 'hello-there', author: 'ana' });
		expect(post.site).toBe('main');
		expect(db.prepare("SELECT id FROM entries WHERE collection = 'settings'").get()).toEqual({ id: 'settings:shop' });
		// the server starts on what was imported, and finds it
		const app = await createApp({ config, db });
		const res = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
		});
		const { token } = (await res.json()) as { token: string };
		const found = await app.request('/api/posts?search=there', { headers: { authorization: `Bearer ${token}` } });
		expect(await found.json()).toMatchObject({ total: 1 });
	});

	it('moves everything to another database, and updates on a second run', () => {
		const from = openDb(':memory:');
		importData(from, config, seed);
		from
			.prepare(
				"INSERT INTO media (id, filename, mime_type, size, created_at) VALUES ('m1', 'a.png', 'image/png', 3, '')",
			)
			.run();
		from.exec("UPDATE entries SET data = json_set(data, '$.cover', 'm1') WHERE collection = 'posts'");
		const file = JSON.parse(JSON.stringify(exportData(from, config)));
		const to = openDb(':memory:');
		expect(importData(to, config, file)).toEqual({ created: 3, updated: 0, problems: [] });
		expect(rows(to)).toEqual(rows(from));
		expect(to.prepare('SELECT filename FROM media').all()).toEqual([{ filename: 'a.png' }]);
		expect(importData(to, config, file)).toEqual({ created: 0, updated: 3, problems: [] });
	});

	it('keeps a private file private, and a file of an older export public', () => {
		const from = openDb(':memory:');
		const add = from.prepare(
			"INSERT INTO media (id, filename, mime_type, size, created_at, private) VALUES (?, ?, 'text/plain', 3, '', ?)",
		);
		add.run('m1', 'secret.txt', 1);
		add.run('m2', 'open.txt', 0);
		const file = JSON.parse(JSON.stringify(exportData(from, config)));
		// an export made before there were private files
		file.media.push({ id: 'm3', filename: 'old.txt', mime_type: 'text/plain', size: 3 });
		const to = openDb(':memory:');
		expect(importData(to, config, file).problems).toEqual([]);
		expect(to.prepare('SELECT id, private FROM media ORDER BY id').all()).toEqual([
			{ id: 'm1', private: 1 },
			{ id: 'm2', private: 0 },
			{ id: 'm3', private: 0 },
		]);
		file.media[0].private = 'yes';
		expect(importData(openDb(':memory:'), config, file).problems.join('\n')).toMatch(/media 0: .*private/);
	});

	it('writes nothing on a dry run or when something is wrong', () => {
		const db = openDb(':memory:');
		expect(importData(db, config, seed, { dryRun: true })).toEqual({ created: 3, updated: 0, problems: [] });
		expect(rows(db)).toEqual([]);
		const bad = {
			entries: [
				{ collection: 'authors', id: 'bo', data: { name: 'Bo' } },
				{ collection: 'posts', id: 'p', data: { author: 'nobody' } },
				{ collection: 'posts', id: 'q', data: { title: 'Q', author: 'nobody', cover: 'none' } },
				{ collection: 'nope', data: {} },
			],
			media: [{ id: '../x', filename: 'a.png', mime_type: 'image/png', size: 1 }],
		};
		const { problems } = importData(db, config, bad);
		expect(problems.join('\n')).toMatch(/unknown collection/);
		expect(problems.join('\n')).toMatch(/posts p\): title: Required/);
		expect(problems.join('\n')).toMatch(/no authors entry with id "nobody"/);
		expect(problems.join('\n')).toMatch(/no file with id "none"/);
		expect(problems.join('\n')).toMatch(/media 0/);
		expect(rows(db)).toEqual([]);
	});

	it('reports a unique value that is taken', () => {
		const db = openDb(':memory:');
		const twice = { entries: [1, 2].map(() => ({ collection: 'posts', data: { title: 'Same' } })) };
		expect(importData(db, config, twice).problems).toEqual([expect.stringMatching(/unique/)]);
		expect(rows(db)).toEqual([]);
	});

	it('carries the feature-flags entries, though the config is the one as written', () => {
		// the config of the CLI has `flags` but not the system collection that createApp adds
		const flagged = defineConfig({
			flags: [{ key: 'launch', type: 'boolean', value: false }],
			collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] }],
		});
		expect(flagged.collections.map((c) => c.slug)).toEqual(['pages']);
		const from = openDb(':memory:');
		const entries = [
			{ collection: 'pages', id: 'p', data: { title: 'Home' } },
			{
				collection: 'feature-flags',
				id: 'f',
				data: { key: 'launch', type: 'boolean', enabled: true },
				published: true,
			},
		];
		expect(importData(from, withSystemCollections(flagged), { entries })).toEqual({
			created: 2,
			updated: 0,
			problems: [],
		});
		const file = JSON.parse(JSON.stringify(exportData(from, flagged)));
		expect(file.entries.map((e: { collection: string }) => e.collection).sort()).toEqual(['feature-flags', 'pages']);
		const to = openDb(':memory:');
		expect(importData(to, flagged, file)).toEqual({ created: 2, updated: 0, problems: [] });
		expect(rows(to)).toEqual(rows(from));
	});
});
