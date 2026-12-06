import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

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
				{ name: 'credits', type: 'blocks', blocks: [{ slug: 'credit', fields: [{ name: 'who', type: 'relation', to: 'authors', many: true }] }] },
			],
		},
	],
});

const refs = (db: ReturnType<typeof openDb>) =>
	db.prepare('SELECT to_collection AS c, to_id AS t, from_id AS f FROM entry_refs ORDER BY 1, 2, 3').all().map((r) => `${r.c}:${r.t}<-${r.f}`);

const put = (db: ReturnType<typeof openDb>, id: string, collection: string, data: object, published: object | null = null) =>
	db
		.prepare('INSERT INTO entries (id, collection, data, created_at, updated_at, published) VALUES (?, ?, ?, ?, ?, ?)')
		.run(id, collection, JSON.stringify(data), 'x', 'x', published && JSON.stringify(published));

describe('the table of references', () => {
	it('is built for entries that were there before the app started', () => {
		const db = openDb(':memory:');
		createApp({ config, db });
		db.exec('DELETE FROM settings WHERE key = \'references_index\'');
		put(db, 'p1', 'posts', { title: 'x', author: 'a1' });
		createApp({ config, db });
		expect(refs(db)).toEqual(['authors:a1<-p1']);
	});

	it('follows creating, editing, publishing and deleting', () => {
		const db = openDb(':memory:');
		createApp({ config, db });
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

	it('finds relations in blocks and localized fields, and not ids in text', () => {
		const db = openDb(':memory:');
		createApp({ config, db });
		put(db, 'p1', 'posts', {
			title: 'a1',
			guest: { en: 'a2', bg: 'a3' },
			credits: [{ blockType: 'credit', who: ['a4', 'a5'] }],
		});
		expect(refs(db)).toEqual(['authors:a2<-p1', 'authors:a3<-p1', 'authors:a4<-p1', 'authors:a5<-p1']);
	});

	it('answers what points to an entry', async () => {
		const db = openDb(':memory:');
		const app = createApp({ config, db });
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
