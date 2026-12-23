import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { entriesStamp, markEntriesChanged, openDb } from './db.ts';
import { applyRenames } from './renames.ts';
import { searchMatch } from './search.ts';

const config = defineConfig({
	localization: { locales: ['en', 'bg'] },
	collections: [
		{ slug: 'authors', fields: [{ name: 'name', type: 'text' }] },
		{
			slug: 'posts',
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{ name: 'guest', type: 'relation', to: 'authors', localized: true },
				{
					name: 'credits',
					type: 'blocks',
					blocks: [{ slug: 'credit', fields: [{ name: 'who', type: 'relation', to: 'authors', many: true }] }],
				},
			],
		},
	],
});

const refs = (db: ReturnType<typeof openDb>) =>
	db
		.prepare('SELECT to_collection AS c, to_id AS t, from_id AS f FROM entry_refs ORDER BY 1, 2, 3')
		.all()
		.map((r) => `${r.c}:${r.t}<-${r.f}`);

const put = (
	db: ReturnType<typeof openDb>,
	id: string,
	collection: string,
	data: object,
	published: object | null = null,
) =>
	db
		.prepare('INSERT INTO entries (id, collection, data, created_at, updated_at, published) VALUES (?, ?, ?, ?, ?, ?)')
		.run(id, collection, JSON.stringify(data), 'x', 'x', published && JSON.stringify(published));

describe('the table of references', () => {
	it('is built for entries that were there before the app started', async () => {
		const db = openDb(':memory:');
		await createApp({ config, db });
		db.exec("DELETE FROM settings WHERE key = 'references_index'");
		put(db, 'p1', 'posts', { title: 'x', author: 'a1' });
		await createApp({ config, db });
		expect(refs(db)).toEqual(['authors:a1<-p1']);
	});

	it('follows creating, editing, publishing and deleting', async () => {
		const db = openDb(':memory:');
		await createApp({ config, db });
		put(db, 'p1', 'posts', { author: 'a1' });
		expect(refs(db)).toEqual(['authors:a1<-p1']);
		db.prepare("UPDATE entries SET data = ? WHERE id = 'p1'").run(JSON.stringify({ author: 'a2' }));
		expect(refs(db)).toEqual(['authors:a2<-p1']);
		// the published copy still points to the old one
		db.prepare("UPDATE entries SET published = ? WHERE id = 'p1'").run(JSON.stringify({ author: 'a1' }));
		expect(refs(db)).toEqual(['authors:a1<-p1', 'authors:a2<-p1']);
		db.prepare("UPDATE entries SET published = NULL WHERE id = 'p1'").run();
		expect(refs(db)).toEqual(['authors:a2<-p1']);
		db.prepare("DELETE FROM entries WHERE id = 'p1'").run();
		expect(refs(db)).toEqual([]);
	});

	it('finds relations in blocks and localized fields, and not ids in text', async () => {
		const db = openDb(':memory:');
		await createApp({ config, db });
		put(db, 'p1', 'posts', {
			title: 'a1',
			guest: { en: 'a2', bg: 'a3' },
			credits: [{ blockType: 'credit', who: ['a4', 'a5'] }],
		});
		expect(refs(db)).toEqual(['authors:a2<-p1', 'authors:a3<-p1', 'authors:a4<-p1', 'authors:a5<-p1']);
	});

	it('answers what points to an entry', async () => {
		const db = openDb(':memory:');
		const app = await createApp({ config, db });
		put(db, 'a1', 'authors', { name: 'A' });
		put(db, 'p1', 'posts', { author: 'a1' });
		const setup = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'a@example.test', password: 'correct horse' }),
		});
		const { token } = (await setup.json()) as { token: string };
		const res = await app.request('/api/authors/a1/references', { headers: { authorization: `Bearer ${token}` } });
		expect(JSON.stringify(await res.json())).toContain('p1');
	});
});

describe('the derived tables', () => {
	it('are rebuilt on start after another process wrote entries without the triggers', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		try {
			const file = join(dir, 'cms.db');
			const server = openDb(file);
			await createApp({ config, db: server });
			put(server, 'p1', 'posts', { title: 'rhubarb', author: 'a1' });
			server.close();

			// such as a CLI command: a connection of its own, with none of the server's triggers
			const other = openDb(file);
			other
				.prepare("UPDATE entries SET data = ? WHERE id = 'p1'")
				.run(JSON.stringify({ title: 'gooseberry', author: 'a2' }));
			put(other, 'p2', 'posts', { title: 'gooseberry fool', author: 'a1' });
			markEntriesChanged(other);
			other.close();

			const db = openDb(file);
			try {
				await createApp({ config, db });
				expect(refs(db)).toEqual(['authors:a1<-p2', 'authors:a2<-p1']);
				const found = (word: string) =>
					db
						.prepare(
							'SELECT e.id FROM entries_search s JOIN entries e ON e.rowid = s.rowid WHERE entries_search MATCH ? ORDER BY 1',
						)
						.all(searchMatch(word, ['d']))
						.map((row) => row.id);
				expect(found('gooseberry')).toEqual(['p1', 'p2']);
				expect(found('rhubarb')).toEqual([]);
			} finally {
				db.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('follow a single entry that moves to a site', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const collections = (shared: boolean) => [
			{ slug: 'authors', shared, fields: [{ name: 'name', type: 'text' as const }] },
			{ slug: 'home', single: true, fields: [{ name: 'author', type: 'relation' as const, to: 'authors' }] },
		];
		try {
			const file = join(dir, 'cms.db');
			const before = openDb(file);
			await createApp({ config: defineConfig({ collections: collections(false) }), db: before });
			put(before, 'home', 'home', { author: 'a1' });
			before.close();
			const db = openDb(file);
			try {
				await createApp({
					config: defineConfig({
						sites: [{ name: 'main', domains: ['main.example.com'] }],
						collections: collections(true),
					}),
					db,
				});
				expect(refs(db)).toEqual(['authors:a1<-home:main']);
			} finally {
				db.close();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('are marked out of date by moving renamed values', () => {
		const db = openDb(':memory:');
		put(db, 'p1', 'posts', { title: 'x' });
		const before = entriesStamp(db);
		const renamed = defineConfig({
			collections: [{ slug: 'posts', fields: [{ name: 'headline', type: 'text', renamedFrom: 'title' }] }],
		});
		applyRenames(db, renamed);
		expect(entriesStamp(db)).not.toBe(before);
	});
});
