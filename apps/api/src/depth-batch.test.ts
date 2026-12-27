import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{ slug: 'orgs', access: { read: 'public' }, fields: [{ name: 'name', type: 'text' }] },
		{
			slug: 'authors',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text' },
				{ name: 'org', type: 'relation', to: 'orgs' },
			],
		},
		{
			slug: 'posts',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
	],
});

/** Seeds `n` posts, each by one of three authors of one of two orgs, and counts the lookups of related entries. */
async function listed(n: number) {
	const db = openDb(':memory:');
	let lookups = 0;
	const prepare = db.prepare.bind(db);
	db.prepare = (sql: string) => {
		const statement = prepare(sql);
		if (/FROM entries WHERE collection = \? AND id/.test(sql)) {
			for (const method of ['get', 'all'] as const) {
				const original = statement[method].bind(statement) as (...args: never[]) => unknown;
				statement[method] = ((...args: never[]) => (lookups++, original(...args))) as never;
			}
		}
		return statement;
	};
	const app = await createApp({ config, db });
	const at = new Date().toISOString();
	const insert = db.prepare(
		'INSERT INTO entries (id, collection, data, created_at, updated_at, published, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
	);
	const add = (id: string, collection: string, doc: object) =>
		insert.run(id, collection, JSON.stringify(doc), at, at, JSON.stringify(doc), at);
	for (let i = 0; i < 2; i++) add(`o${i}`, 'orgs', { name: `Org ${i}` });
	for (let i = 0; i < 3; i++) add(`a${i}`, 'authors', { name: `Author ${i}`, org: `o${i % 2}` });
	for (let i = 0; i < n; i++)
		add(`p${String(i).padStart(3, '0')}`, 'posts', { title: `Post ${i}`, author: `a${i % 3}` });
	lookups = 0;
	const res = await app.request('/api/posts?depth=2&sort=title&limit=50');
	const body = (await res.json()) as { docs: { id: string; author: { name: string; org: { name: string } } }[] };
	return { lookups, docs: body.docs };
}

describe('depth', () => {
	it('looks related entries up once per level, however many entries are listed', async () => {
		const few = await listed(5);
		const many = await listed(30);
		expect(few.lookups).toBe(many.lookups);
		expect(few.lookups).toBeLessThanOrEqual(2);
		expect(many.docs).toHaveLength(30);
		expect(many.docs.find((d) => d.id === 'p004')!.author).toMatchObject({
			id: 'a1',
			name: 'Author 1',
			org: { id: 'o1', name: 'Org 1' },
		});
	});
});
