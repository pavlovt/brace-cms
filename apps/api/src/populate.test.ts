import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

// Reading a list with `depth` and a tree path takes a handful of queries, however many entries it holds.

const config = defineConfig({
	collections: [
		{
			slug: 'people',
			useAsTitle: 'name',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'photo', type: 'upload' },
			],
		},
		{
			slug: 'articles',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'cover', type: 'upload' },
				{ name: 'gallery', type: 'upload', many: true },
				{ name: 'author', type: 'relation', to: 'people' },
				{ name: 'editor', type: 'relation', to: 'people', access: { read: ({ user }) => user !== null } },
				{ name: 'badge', type: 'upload', access: { read: ({ user }) => user !== null } },
			],
		},
		{
			slug: 'pages',
			useAsTitle: 'title',
			tree: true,
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'slug', type: 'slug' },
			],
		},
	],
});

let db: ReturnType<typeof openDb>;
let app: ReturnType<typeof createApp>;
let token: string;
let queries: string[];
let watching = false;

const send = async (method: string, path: string, body?: unknown, auth = true) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as any };
};
const make = async (slug: string, body: unknown) => (await send('POST', `/api/${slug}?publish=1`, body)).body;
const file = (id: string) =>
	db
		.prepare("INSERT INTO media (id, filename, mime_type, size, created_at) VALUES (?, ?, 'application/pdf', 1, '2020-01-01T00:00:00.000Z')")
		.run(id, `${id}.pdf`);
/** The queries a request made: their SQL, with the values bound to them. */
const watch = async (path: string) => {
	queries = [];
	watching = true;
	const res = await send('GET', path, undefined, false);
	watching = false;
	return res;
};
const on = (table: string) => queries.filter((q) => new RegExp(`FROM ${table}\\b`).test(q));

beforeEach(async () => {
	db = openDb(':memory:');
	const prepare = db.prepare.bind(db);
	db.prepare = (sql: string) => {
		const statement = prepare(sql);
		for (const method of ['get', 'all'] as const) {
			const original = statement[method].bind(statement);
			(statement[method] as unknown) = (...args: unknown[]) => {
				if (watching) queries.push(`${sql} ${JSON.stringify(args)}`);
				return (original as (...a: unknown[]) => unknown)(...args);
			};
		}
		return statement;
	};
	app = createApp({ config, db });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});

describe('files in a list', () => {
	it('are looked up together, at any depth', async () => {
		for (let i = 0; i < 6; i++) {
			for (const id of [`c${i}`, `g${i}`, `h${i}`, `p${i}`]) file(id);
			const person = await make('people', { name: `P${i}`, photo: `p${i}` });
			await make('articles', { title: `A${i}`, cover: `c${i}`, gallery: [`g${i}`, `h${i}`], author: person.id });
		}
		const res = await watch('/api/articles?sort=title&depth=2');
		expect(res.body.docs).toHaveLength(6);
		expect(res.body.docs[2]).toMatchObject({
			cover: { id: 'c2', filename: 'c2.pdf', url: '/uploads/c2/c2.pdf' },
			gallery: [{ id: 'g2' }, { id: 'h2' }],
			author: { name: 'P2', photo: { id: 'p2', filename: 'p2.pdf' } },
		});
		expect(on('media')).toHaveLength(1);
		// the authors, and their photos, in one query each
		expect(on('entries').filter((q) => q.includes('json_each'))).toHaveLength(1);
	});

	it('stay null when the file is gone, and are not looked up twice', async () => {
		file('c0');
		const a = await make('articles', { title: 'A', cover: 'c0', gallery: ['c0'] });
		db.prepare('DELETE FROM media WHERE id = ?').run('c0');
		const res = await watch(`/api/articles/${a.id}?depth=1`);
		expect(res.body).toMatchObject({ cover: null, gallery: [null] });
		expect(on('media')).toHaveLength(1);
	});

	it('are looked up in chunks, so a long list stays below the limit on variables', async () => {
		const ids = Array.from({ length: 1200 }, (_, i) => `f${i}`);
		const insert = db.prepare("INSERT INTO media (id, filename, mime_type, size, created_at) VALUES (?, ?, 'application/pdf', 1, '2020-01-01T00:00:00.000Z')");
		for (const id of ids) insert.run(id, `${id}.pdf`);
		const a = await make('articles', { title: 'A', gallery: ids });
		const res = await watch(`/api/articles/${a.id}?depth=1`);
		expect(res.body.gallery).toHaveLength(1200);
		expect(res.body.gallery[1199].id).toBe('f1199');
		expect(on('media').length).toBeLessThanOrEqual(3);
	});
});

describe('the path of a tree', () => {
	it('is found a level at a time for a whole list', async () => {
		let parent: string | undefined;
		const ids: string[] = [];
		for (let i = 0; i < 6; i++) {
			parent = (await make('pages', { title: `P${i}`, parent })).id as string;
			ids.push(parent);
		}
		const res = await watch('/api/pages?limit=50&sort=title');
		expect(res.body.docs.map((d: any) => d.path)).toEqual(
			[1, 2, 3, 4, 5, 6].map((n) => `/${Array.from({ length: n }, (_, i) => `p${i}`).join('/')}`),
		);
		// the count, the page, the entries themselves, then one query for each level of parents
		expect(on('entries').length).toBeLessThanOrEqual(2 + 1 + 5);
	});

	it('is null while a parent is not published, and found for a draft', async () => {
		const a = await make('pages', { title: 'A' });
		const b = (await send('POST', '/api/pages', { title: 'B', parent: a.id })).body;
		await send('POST', `/api/pages/${a.id}/unpublish`);
		await send('POST', `/api/pages/${b.id}/publish`);
		expect((await send('GET', '/api/pages', undefined, false)).body.docs.map((d: any) => d.path)).toEqual([null]);
		expect((await send('GET', '/api/pages?draft=1&sort=title')).body.docs.map((d: any) => d.path)).toEqual(['/a', '/a/b']);
	});
});

describe('a field the reader may not see', () => {
	it('does not get what it points to looked up', async () => {
		file('secret-file');
		const editor = await make('people', { name: 'Editor', photo: undefined });
		const author = await make('people', { name: 'Author' });
		const a = await make('articles', { title: 'A', author: author.id, editor: editor.id, badge: 'secret-file' });
		for (const path of ['/api/articles?depth=2', `/api/articles/${a.id}?depth=2`, `/api/articles?depth=1&select=editor,badge,title`]) {
			const res = await watch(path);
			expect(res.status, path).toBe(200);
			expect(JSON.stringify(res.body), path).not.toMatch(/Editor|secret-file/);
			expect(queries.filter((q) => q.includes(editor.id) || q.includes('secret-file')), path).toEqual([]);
		}
		// the reader who may see them gets them
		queries = [];
		const seen = await send('GET', `/api/articles/${a.id}?depth=1`);
		expect(seen.body).toMatchObject({ editor: { name: 'Editor' }, badge: { id: 'secret-file' } });
	});
});
