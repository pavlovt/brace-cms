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
let app: Awaited<ReturnType<typeof createApp>>;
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
		.prepare(
			"INSERT INTO media (id, filename, mime_type, size, created_at) VALUES (?, ?, 'application/pdf', 1, '2020-01-01T00:00:00.000Z')",
		)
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

const boot = async (cfg: typeof config) => {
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
	app = await createApp({ config: cfg, db });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
};
beforeEach(() => boot(config));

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
		const insert = db.prepare(
			"INSERT INTO media (id, filename, mime_type, size, created_at) VALUES (?, ?, 'application/pdf', 1, '2020-01-01T00:00:00.000Z')",
		);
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
		expect((await send('GET', '/api/pages?draft=1&sort=title')).body.docs.map((d: any) => d.path)).toEqual([
			'/a',
			'/a/b',
		]);
	});
});

describe('a field the reader may not see', () => {
	it('does not get what it points to looked up', async () => {
		file('secret-file');
		const editor = await make('people', { name: 'Editor', photo: undefined });
		const author = await make('people', { name: 'Author' });
		const a = await make('articles', { title: 'A', author: author.id, editor: editor.id, badge: 'secret-file' });
		for (const path of [
			'/api/articles?depth=2',
			`/api/articles/${a.id}?depth=2`,
			`/api/articles?depth=1&select=editor,badge,title`,
		]) {
			const res = await watch(path);
			expect(res.status, path).toBe(200);
			expect(JSON.stringify(res.body), path).not.toMatch(/Editor|secret-file/);
			expect(
				queries.filter((q) => q.includes(editor.id) || q.includes('secret-file')),
				path,
			).toEqual([]);
		}
		// the reader who may see them gets them
		queries = [];
		const seen = await send('GET', `/api/articles/${a.id}?depth=1`);
		expect(seen.body).toMatchObject({ editor: { name: 'Editor' }, badge: { id: 'secret-file' } });
	});
});

describe('a field rule', () => {
	const rulesRun: string[] = [];
	const rules = defineConfig({
		collections: [
			{
				slug: 'targets',
				useAsTitle: 'name',
				access: { read: 'public' },
				fields: [
					{ name: 'name', type: 'text', required: true },
					{
						name: 'secret',
						type: 'text',
						access: {
							read: async ({ user, doc }) => {
								await Promise.resolve();
								if (doc) rulesRun.push((doc as { id: string }).id);
								return user !== null;
							},
						},
					},
				],
			},
			{
				slug: 'holders',
				useAsTitle: 'title',
				access: { read: 'public' },
				fields: [
					{ name: 'title', type: 'text', required: true },
					{ name: 'targets', type: 'relation', to: 'targets', many: true },
				],
			},
			{
				slug: 'owned',
				useAsTitle: 'title',
				access: { read: 'public' },
				fields: [
					{ name: 'title', type: 'text', required: true },
					{ name: 'owner', type: 'relation', to: 'targets' },
					// a rule reads the stored entry: a relation in it is an id, whatever `depth` is
					{ name: 'asId', type: 'text', access: { read: ({ doc }) => typeof (doc as any)?.owner === 'string' } },
					{ name: 'asEntry', type: 'text', access: { read: ({ doc }) => (doc as any)?.owner?.name === 'Owner' } },
				],
			},
		],
	});
	beforeEach(() => boot(rules as never));

	it('runs once for each related entry, however many point to it', async () => {
		const targets = [
			await make('targets', { name: 'T1', secret: 's' }),
			await make('targets', { name: 'T2', secret: 's' }),
		];
		for (let i = 0; i < 3; i++) await make('holders', { title: `H${i}`, targets: targets.map((t) => t.id) });
		// holders of holders: depth 2 reads the targets of a target too
		rulesRun.length = 0;
		const res = await watch('/api/holders?depth=2');
		expect(res.body.docs).toHaveLength(3);
		expect(res.body.docs[0].targets.map((t: any) => t.name).sort()).toEqual(['T1', 'T2']);
		expect(res.body.docs[0].targets[0].secret).toBeUndefined();
		expect(rulesRun.sort()).toEqual(targets.map((t) => t.id).sort());
	});

	it('is given the stored entry, with relations as ids, at depth 1', async () => {
		const owner = await make('targets', { name: 'Owner' });
		const entry = await make('owned', { title: 'O', owner: owner.id });
		// written past the rules that guard writes, which see no entry to read from
		db.prepare(
			"UPDATE entries SET data = json_set(data, '$.asId', 'x', '$.asEntry', 'y'), published = json_set(published, '$.asId', 'x', '$.asEntry', 'y') WHERE id = ?",
		).run(entry.id);
		for (const path of [`/api/owned/${entry.id}?depth=1`, '/api/owned?depth=1']) {
			const res = await send('GET', path, undefined, false);
			const doc = res.body.docs?.[0] ?? res.body;
			expect(doc.owner, path).toMatchObject({ id: owner.id, name: 'Owner' });
			expect(doc.asId, path).toBe('x');
			expect(doc.asEntry, path).toBeUndefined();
		}
	});
});

describe('what a list does not follow', () => {
	const multi = defineConfig({
		sites: [{ name: 'main' }, { name: 'shop' }],
		collections: [
			{
				slug: 'posts',
				useAsTitle: 'title',
				access: { read: 'public' },
				fields: [
					{ name: 'title', type: 'text', required: true },
					{ name: 'buddy', type: 'relation', to: 'posts' },
					{ name: 'vault', type: 'relation', to: 'vaults' },
					{ name: 'cover', type: 'upload' },
					{ name: 'friends', type: 'relation', to: 'posts', many: true },
					{ name: 'gallery', type: 'upload', many: true },
				],
			},
			{
				slug: 'vaults',
				useAsTitle: 'name',
				access: { read: ({ user }) => user !== null },
				fields: [
					{ name: 'name', type: 'text', required: true },
					{ name: 'buddy', type: 'relation', to: 'posts' },
				],
			},
		],
	});
	beforeEach(() => boot(multi as never));
	const entry = async (slug: string, body: object, query = 'site=main&publish=1') => {
		const res = await send('POST', `/api/${slug}?${query}`, body);
		expect(res.status, JSON.stringify(res.body)).toBe(201);
		return res.body.id as string;
	};
	/** Points a stored entry (draft and published copy) at something the API wouldn't let it. */
	const point = (id: string, field: string, value: unknown) =>
		db
			.prepare(
				"UPDATE entries SET data = json_set(data, '$.' || ?, json(?)), published = json_set(published, '$.' || ?, json(?)) WHERE id = ?",
			)
			.run(field, JSON.stringify(value), field, JSON.stringify(value), id);
	const read = (path: string) => watch(`${path}${path.includes('?') ? '&' : '?'}site=main&depth=3`);

	it('leaves out an entry of another site, an unpublished one and one in a collection it may not read', async () => {
		const deep = await entry('posts', { title: 'Deep' });
		const friend = await entry('posts', { title: 'Friend' });
		const other = await entry('posts', { title: 'Other site' }, 'site=shop&publish=1');
		const draft = await entry('posts', { title: 'Draft', buddy: deep }, 'site=main');
		const vault = await entry('vaults', { name: 'Vault', buddy: deep });
		point(other, 'buddy', deep);
		const holder = await entry('posts', { title: 'Holder', buddy: draft, vault, friends: [friend] });
		point(holder, 'friends', [other, friend]);
		for (const path of ['/api/posts?sort=title', `/api/posts/${holder}`]) {
			const res = await read(path);
			expect(res.status, path).toBe(200);
			const body = JSON.stringify(res.body);
			expect(body, path).not.toMatch(/Other site|Draft|Vault/);
			const doc = res.body.docs?.find((d: any) => d.id === holder) ?? res.body;
			expect(doc.buddy, path).toBeNull();
			// an id into a collection the reader can't read stays an id
			expect(doc.vault, path).toBe(vault);
			expect(
				doc.friends.map((f: any) => f?.title ?? null),
				path,
			).toEqual([null, 'Friend']);
			// the vault is never looked up, nor what the entries left out point to (only they point to `deep`)
			expect(
				queries.filter((q) => q.includes(vault)),
				path,
			).toEqual([]);
			expect(
				queries.filter((q) => q.includes(deep)),
				path,
			).toEqual([]);
			expect(JSON.stringify(doc), path).not.toContain('Deep');
		}
	});

	it('takes `constructor` and `__proto__` for ids, not for keys', async () => {
		const holder = await entry('posts', { title: 'Holder' });
		point(holder, 'buddy', 'constructor');
		point(holder, 'cover', '__proto__');
		point(holder, 'friends', ['__proto__', 'constructor']);
		point(holder, 'gallery', ['constructor', '__proto__']);
		for (const path of ['/api/posts', `/api/posts/${holder}`]) {
			const res = await read(path);
			expect(res.status, path).toBe(200);
			const doc = res.body.docs?.[0] ?? res.body;
			expect(doc).toMatchObject({ buddy: null, cover: null, friends: [null, null], gallery: [null, null] });
		}
	});
});
