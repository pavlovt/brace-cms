import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, type Config } from '@brace-cms/schema';
import example from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { backup } from './backup.ts';
import { openDb } from './db.ts';
import { searchMatch, syncSearch } from './search.ts';

const config = defineConfig({ collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] }] });

describe('search query', () => {
	it('quotes every word, over the columns asked for', () => {
		expect(searchMatch('apple  "pie"', ['d', 'd0'])).toBe('{d d0} : ("apple" """pie""")');
	});

	it('leaves out words the index can’t look up', () => {
		expect(searchMatch('a bb ябъ', ['p'])).toBe('{p} : ("ябъ")');
		expect(searchMatch('a b', ['p'])).toBeNull();
		expect(searchMatch('\u0000abc\u0000', ['p'])).toBe('{p} : ("abc")');
		expect(searchMatch(Array(20).fill('word').join(' '), ['p'])!.match(/word/g)).toHaveLength(16);
	});

	it('is never a syntax error', () => {
		const db = openDb(':memory:');
		syncSearch(db, config);
		const query = db.prepare('SELECT rowid FROM entries_search WHERE entries_search MATCH ?');
		const inputs = [
			'"""',
			'""""',
			'***',
			'NEAR(a b)',
			'AND OR NOT',
			'{d}: x',
			'^abc',
			'a"b"c',
			'\u0000abc\u0000',
			'\ud800abc',
			'"éte"',
			'---',
			'(((',
			'abc*',
			"a'b'c",
		];
		for (const input of inputs) {
			const match = searchMatch(input, ['d', 'p']);
			if (match !== null) expect(() => query.all(match), input).not.toThrow();
		}
	});
});

describe('search index', () => {
	it('holds the draft, and the published copy once there is one', () => {
		const db = openDb(':memory:');
		syncSearch(db, config);
		const found = (column: string, word: string) =>
			db
				.prepare('SELECT count(*) AS n FROM entries_search WHERE entries_search MATCH ?')
				.get(searchMatch(word, [column])) as { n: number };
		db.prepare(
			"INSERT INTO entries (id, collection, data, created_at, updated_at) VALUES ('1', 'pages', ?, '', '')",
		).run(JSON.stringify({ title: 'Draft words' }));
		expect([found('d', 'draft').n, found('p', 'draft').n]).toEqual([1, 0]);
		db.exec('UPDATE entries SET published = data');
		expect(found('p', 'draft').n).toBe(1);
		db.exec('DELETE FROM entries');
		expect([found('d', 'draft').n, found('p', 'draft').n]).toEqual([0, 0]);
	});
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const admin = { email: 'admin@example.com', password: 'correct horse' };

const send = (method: string, path: string, body?: unknown) =>
	app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const start = async (config: Config, db: DatabaseSync = openDb(':memory:')) => {
	app = await createApp({ config, db });
	token = '';
	const first = await send('POST', '/api/auth/setup', admin);
	const res = first.ok ? first : await send('POST', '/api/auth/login', admin);
	token = ((await res.json()) as { token: string }).token;
};
const make = async (collection: string, body: unknown, query = '?publish=1') => {
	const res = await send('POST', `/api/${collection}${query}`, body);
	expect(res.status, await res.clone().text()).toBe(201);
	return ((await res.json()) as { id: string }).id;
};
/** The ids a search of posts finds, in the order given. */
const search = async (words: string, query = '') => {
	const res = await send('GET', `/api/posts?search=${encodeURIComponent(words)}${query}`);
	expect(res.status, await res.clone().text()).toBe(200);
	const { docs, total } = (await res.json()) as { docs: { id: string }[]; total: number };
	expect(total).toBe(docs.length);
	return docs.map((doc) => doc.id);
};
const paragraph = (text: string) => ({
	type: 'doc',
	content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('full-text search', () => {
	beforeEach(() => start(example));

	it('looks through text, rich text, groups, arrays and blocks', async () => {
		const id = await make('posts', {
			title: 'Kubernetes basics',
			body: paragraph('Ябълка and café'),
			content: [
				{ blockType: 'quote', text: 'quotable' },
				{ blockType: 'text', body: paragraph('blockword') },
			],
			seo: { description: 'described' },
			credits: [{ role: 'Photographer' }],
		});
		await make('posts', { title: 'Another' });
		// part of a word, any case, with or without accents
		for (const word of [
			'Kubernetes',
			'ubernet',
			'KUBERNETES',
			'ЯБЪЛ',
			'cafe',
			'quotable',
			'blockword',
			'described',
			'Photographer',
		]) {
			expect(await search(word), word).toEqual([id]);
		}
		expect(await search('kubernetes quotable')).toEqual([id]);
		expect(await search('kubernetes another')).toEqual([]);
	});

	it('finds Arabic with or without vowel marks, and inside a word with an article', async () => {
		const id = await make('posts', { title: 'وَالْكِتَابُ' });
		expect(await search('كتاب')).toEqual([id]);
	});

	it('puts the best match first, unless a sort is given', async () => {
		const once = await make('posts', {
			title: 'A walnut',
			seo: { description: 'a long text about many other things entirely' },
		});
		const often = await make('posts', { title: 'Walnut walnut', seo: { description: 'walnut' } });
		expect(await search('walnut')).toEqual([often, once]);
		expect(await search('walnut', '&sort=title')).toEqual([once, often]);
	});

	it('reads drafts only when asked to', async () => {
		const id = await make('posts', { title: 'Alpha' });
		await send('PATCH', `/api/posts/${id}`, { title: 'Bravo' });
		expect(await search('bravo')).toEqual([]);
		expect(await search('alpha')).toEqual([id]);
		expect(await search('bravo', '&draft=1')).toEqual([id]);
		const draft = await make('posts', { title: 'Charlie' }, '');
		expect(await search('charlie')).toEqual([]);
		expect(await search('charlie', '&draft=1')).toEqual([draft]);
		await send('DELETE', `/api/posts/${id}`);
		expect(await search('alpha')).toEqual([]);
	});

	it('takes anything typed as words, and finds nothing for ones too short', async () => {
		const id = await make('posts', { title: 'Kubernetes' });
		expect(await search('ab')).toEqual([]);
		expect(await search('ab kubernetes')).toEqual([id]);
		for (const input of ['"', 'NEAR(', '***', '\u0000abc', "'; DROP TABLE entries; --"]) await search(input);
	});

	it('never looks in a field with a read rule', async () => {
		await start(
			defineConfig({
				collections: [
					{
						slug: 'posts',
						fields: [
							{ name: 'title', type: 'text' },
							{ name: 'secret', type: 'text', access: { read: () => true } },
						],
					},
				],
			}),
		);
		const id = await make('posts', { title: 'Open', secret: 'hunter2' });
		expect(await (await send('GET', '/api/posts/' + id)).json()).toMatchObject({ secret: 'hunter2' });
		expect(await search('hunter2')).toEqual([]);
		expect(await search('hunter2', '&draft=1')).toEqual([]);
	});

	it('searches the language asked for, with the default where it has no text', async () => {
		await start(
			defineConfig({
				localization: { locales: ['en', 'bg'] },
				collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text', required: true, localized: true }] }],
			}),
		);
		const both = await make('posts', { title: { en: 'Orchard', bg: 'Градина' } }, '?publish=1&locale=all');
		const english = await make('posts', { title: { en: 'Orchid' } }, '?publish=1&locale=all');
		expect(await search('градина', '&locale=bg')).toEqual([both]);
		expect(await search('градина')).toEqual([]);
		expect(await search('orchid', '&locale=bg')).toEqual([english]);
		expect(await search('orchard', '&locale=bg')).toEqual([]);
		expect(await search('градина', '&locale=all')).toEqual([both]);
	});

	it('stays within the site', async () => {
		await start(
			defineConfig({
				sites: [{ name: 'main' }, { name: 'shop' }],
				collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
			}),
		);
		const id = await make('posts', { title: 'Mainstay' });
		expect(await search('mainstay')).toEqual([id]);
		expect(await search('mainstay', '&site=shop')).toEqual([]);
	});

	it('is undone with a change that a hook refuses', async () => {
		await start(
			defineConfig({
				collections: [
					{
						slug: 'posts',
						fields: [{ name: 'title', type: 'text' }],
						hooks: {
							afterChange: [
								({ operation }) => {
									if (operation === 'update') throw new Error('no');
								},
							],
						},
					},
				],
			}),
		);
		const id = await make('posts', { title: 'Original' }, '');
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect((await send('PATCH', `/api/posts/${id}`, { title: 'Replaced' })).status).toBe(500);
		vi.restoreAllMocks();
		expect(await search('replaced', '&draft=1')).toEqual([]);
		expect(await search('original', '&draft=1')).toEqual([id]);
	});
});

describe('the search index in a database', () => {
	let dir: string;
	let handles: DatabaseSync[];
	const open = (file = 'cms.db') => {
		const db = openDb(join(dir, file));
		handles.push(db);
		return db;
	};
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		handles = [];
	});
	afterEach(() => {
		for (const db of handles) db.close();
		rmSync(dir, { recursive: true, force: true });
	});

	const withRule = (hidden: boolean) =>
		defineConfig({
			collections: [
				{
					slug: 'posts',
					fields: [{ name: 'notes', type: 'textarea', access: hidden ? { read: () => false } : undefined }],
				},
			],
		});

	it('is rebuilt when the config changes what it holds, and is in backups', async () => {
		await start(withRule(false), open());
		const id = await make('posts', { notes: 'rhubarb' });
		await start(withRule(true), open());
		expect(await search('rhubarb')).toEqual([]);
		const db = open();
		await start(withRule(false), db);
		expect(await search('rhubarb')).toEqual([id]);

		backup(db, join(dir, 'copy.db'));
		await start(withRule(false), open('copy.db'));
		expect(await search('rhubarb')).toEqual([id]);
	});

	it('lets other connections write', async () => {
		await start(withRule(false), open());
		await make('posts', { notes: 'rhubarb' });
		expect(() => open().exec("UPDATE entries SET data = json_set(data, '$.notes', 'changed')")).not.toThrow();
	});
});
