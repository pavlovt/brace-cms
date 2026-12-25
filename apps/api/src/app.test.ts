import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Collection, defineConfig } from '@brace-cms/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { base32, totp } from './auth.ts';
import { backup } from './backup.ts';
import { openDb } from './db.ts';
import { imageInfo, safeFilename } from './media.ts';
import { coverCrop, parseVariant } from './variants.ts';
import { sign } from './webhooks.ts';

let app: Awaited<ReturnType<typeof createApp>>;
let token: string | undefined;

const send = (method: string, path: string, body?: unknown, as = token) =>
	app.request(path, {
		method,
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(as ? { authorization: `Bearer ${as}` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const get = (path: string) => send('GET', path);

const admin = { email: 'admin@example.com', password: 'correct horse' };

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	token = undefined;
	const res = await send('POST', '/api/auth/setup', admin);
	token = ((await res.json()) as { token: string }).token;
});

const create = async (collection: string, body: unknown) => {
	const res = await send('POST', `/api/${collection}?publish=1`, body);
	expect(res.status).toBe(201);
	return (await res.json()) as { id: string } & Record<string, unknown>;
};

describe('content API', () => {
	it('lists the collections', async () => {
		const res = await get('/api/collections');
		const body = (await res.json()) as { slug: string }[];
		expect(body.map((c) => c.slug)).toEqual(['settings', 'authors', 'posts']);
	});

	it('creates, reads, updates and deletes an entry', async () => {
		const post = await create('posts', { title: 'Hello', featured: true });
		expect(post).toMatchObject({ title: 'Hello', featured: true });
		expect(post.createdAt).toBe(post.updatedAt);

		const read = await get(`/api/posts/${post.id}?draft=1`);
		expect(await read.json()).toEqual(post);

		const patched = await send('PATCH', `/api/posts/${post.id}`, { title: 'Bye', featured: null });
		expect(patched.status).toBe(200);
		expect(await patched.json()).toMatchObject({ title: 'Bye', featured: null });

		expect((await send('DELETE', `/api/posts/${post.id}`)).status).toBe(204);
		expect((await get(`/api/posts/${post.id}`)).status).toBe(404);
		expect((await send('DELETE', `/api/posts/${post.id}`)).status).toBe(404);
	});

	it('rejects invalid documents with issues per field', async () => {
		const res = await send('POST', '/api/posts', { title: '', category: 'nope' });
		expect(res.status).toBe(400);
		const body = (await res.json()) as { issues: Record<string, string[]> };
		expect(Object.keys(body.issues).sort()).toEqual(['category', 'title']);
	});

	it('rejects a PATCH that clears a required field', async () => {
		const post = await create('posts', { title: 'Hello' });
		const res = await send('PATCH', `/api/posts/${post.id}`, { title: null });
		expect(res.status).toBe(400);
	});

	it('rejects broken JSON', async () => {
		const res = await app.request('/api/posts', {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
			body: '{',
		});
		expect(res.status).toBe(400);
	});

	it('returns 404 for an unknown collection', async () => {
		expect((await get('/api/nope')).status).toBe(404);
		expect((await get('/api/nope/1')).status).toBe(404);
	});

	it('checks and populates relations', async () => {
		const bad = await send('POST', '/api/posts', { title: 'x', author: 'missing' });
		expect(bad.status).toBe(400);

		const author = await create('authors', { name: 'Ana' });
		const post = await create('posts', { title: 'x', author: author.id });
		const res = await get(`/api/posts/${post.id}?depth=1`);
		expect(await res.json()).toMatchObject({ author: { id: author.id, name: 'Ana' } });
	});

	it('paginates, sorts and searches', async () => {
		for (const title of ['b', 'a', 'c', 'a_c']) await create('posts', { title });

		const sorted = await (await get('/api/posts?sort=title&limit=2&page=2')).json();
		expect(sorted).toMatchObject({ total: 4, page: 2, limit: 2 });
		expect(sorted.docs.map((d: { title: string }) => d.title)).toEqual(['b', 'c']);

		// `_` is matched literally, not as a LIKE wildcard
		const found = await (await get('/api/posts?q=a_')).json();
		expect(found.docs.map((d: { title: string }) => d.title)).toEqual(['a_c']);

		expect((await get('/api/posts?sort=nope')).status).toBe(400);
	});
});

describe('auth', () => {
	it('needs a token for collections that are not public', async () => {
		expect((await send('GET', '/api/authors', undefined, '')).status).toBe(401);
		// a token that is sent must be valid, even for a public collection
		for (const path of ['/api/collections', '/api/authors', '/api/posts']) {
			expect((await send('GET', path, undefined, 'wrong')).status).toBe(401);
		}
		expect((await send('POST', '/api/posts', { title: 'x' }, '')).status).toBe(401);
	});

	it('allows setup only once', async () => {
		expect(await (await send('GET', '/api/auth/status', undefined, '')).json()).toEqual({
			setupRequired: false,
		});
		const again = await send('POST', '/api/auth/setup', { email: 'x@example.com', password: 'password1' }, '');
		expect(again.status).toBe(409);
	});

	it('rejects a weak first password', async () => {
		app = await createApp({ config, db: openDb(':memory:') });
		expect(await (await send('GET', '/api/auth/status', undefined, '')).json()).toEqual({
			setupRequired: true,
		});
		const res = await send('POST', '/api/auth/setup', { email: 'a@example.com', password: 'short' }, '');
		expect(res.status).toBe(400);
		expect(Object.keys((await res.json()).issues)).toEqual(['password']);
	});

	it('logs in and out', async () => {
		const res = await send('POST', '/api/auth/login', { email: ' Admin@Example.com ', password: admin.password }, '');
		expect(res.status).toBe(200);
		const { token: session, user } = await res.json();
		expect(user.email).toBe(admin.email);
		expect((await send('GET', '/api/auth/me', undefined, session)).status).toBe(200);

		expect((await send('POST', '/api/auth/logout', undefined, session)).status).toBe(204);
		expect((await send('GET', '/api/auth/me', undefined, session)).status).toBe(401);
		expect((await send('GET', '/api/posts', undefined, session)).status).toBe(401);
	});

	it('locks an email after too many failed logins', async () => {
		const login = (password: string) => send('POST', '/api/auth/login', { email: admin.email, password }, '');
		for (let i = 0; i < 5; i++) expect((await login('wrong password')).status).toBe(401);
		const locked = await login(admin.password);
		expect(locked.status).toBe(429);
		expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
	});

	it('gives the same answer for an unknown email and a wrong password', async () => {
		const unknown = await send('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'x' }, '');
		const wrong = await send('POST', '/api/auth/login', { email: admin.email, password: 'x' }, '');
		expect(unknown.status).toBe(401);
		expect(await unknown.json()).toEqual(await wrong.json());
	});
});

describe('API keys and public access', () => {
	const createKey = async (body: Record<string, unknown>) => {
		const res = await send('POST', '/api/keys', body);
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string; key: string; prefix: string };
	};

	it('shows the key once and lists only its prefix', async () => {
		const created = await createKey({ name: 'Website', access: 'read' });
		expect(created.key).toMatch(/^bk_/);
		expect(created.key.startsWith(created.prefix)).toBe(true);

		const list = await (await get('/api/keys')).json();
		expect(list).toEqual([expect.objectContaining({ id: created.id, name: 'Website', collections: null })]);
		expect(JSON.stringify(list)).not.toContain(created.key);
	});

	it('rejects a bad key request', async () => {
		const res = await send('POST', '/api/keys', { name: '', access: 'admin', collections: ['nope'] });
		expect(res.status).toBe(400);
		expect(Object.keys((await res.json()).issues).sort()).toEqual(['access', 'collections.0', 'name']);
	});

	it('limits a read key to reading', async () => {
		const { key } = await createKey({ name: 'Website', access: 'read' });
		const author = await create('authors', { name: 'Ana' });
		expect((await send('GET', `/api/authors/${author.id}`, undefined, key)).status).toBe(200);
		expect((await send('POST', '/api/authors', { name: 'x' }, key)).status).toBe(403);
		expect((await send('DELETE', `/api/authors/${author.id}`, undefined, key)).status).toBe(403);
	});

	it('limits a key to its collections', async () => {
		const { key } = await createKey({ name: 'Importer', access: 'write', collections: ['posts'] });
		expect((await send('POST', '/api/posts', { title: 'x' }, key)).status).toBe(201);
		expect((await send('POST', '/api/authors', { name: 'x' }, key)).status).toBe(403);
		expect((await send('GET', '/api/authors', undefined, key)).status).toBe(403);
		const listed = (await (await send('GET', '/api/collections', undefined, key)).json()) as { slug: string }[];
		expect(listed.map((c) => c.slug)).toEqual(['posts']);
	});

	it('stops working once revoked', async () => {
		const { id, key } = await createKey({ name: 'Old', access: 'read' });
		expect((await send('DELETE', `/api/keys/${id}`)).status).toBe(204);
		expect((await send('GET', '/api/authors', undefined, key)).status).toBe(401);
	});

	it('lets only logged-in users manage keys', async () => {
		const { key } = await createKey({ name: 'Website', access: 'write' });
		expect((await send('GET', '/api/keys', undefined, key)).status).toBe(403);
		expect((await send('POST', '/api/keys', { name: 'x', access: 'write' }, key)).status).toBe(403);
		expect((await send('GET', '/api/keys', undefined, '')).status).toBe(401);
	});

	it('lets anyone read a public collection, and nothing else', async () => {
		const author = await create('authors', { name: 'Ana' });
		const post = await create('posts', { title: 'Hi', author: author.id });

		const anon = (method: string, path: string, body?: unknown) => send(method, path, body, '');
		expect((await anon('GET', `/api/posts/${post.id}`)).status).toBe(200);
		expect((await anon('GET', '/api/posts')).status).toBe(200);
		expect((await anon('GET', `/api/authors/${author.id}`)).status).toBe(401);
		expect((await anon('POST', '/api/posts', { title: 'x' })).status).toBe(401);
		expect((await anon('PATCH', `/api/posts/${post.id}`, { title: 'x' })).status).toBe(401);
		const listed = (await (await anon('GET', '/api/collections')).json()) as { slug: string }[];
		expect(listed.map((c) => c.slug)).toEqual(['posts']);

		// depth=1 doesn't reveal the author, which isn't public
		const deep = await (await anon('GET', `/api/posts/${post.id}?depth=1`)).json();
		expect(deep.author).toBe(author.id);
	});
});

describe('a page number beyond any list', () => {
	it.each(['1e20', '1e300', '1e400'])('page=%s is an empty page, not a server error', async (page) => {
		for (const path of ['/api/posts', '/api/audit', '/api/media']) {
			const res = await send('GET', `${path}?page=${page}`);
			expect(res.status, path).toBeLessThan(500);
		}
	});
});

describe('drafts and publishing', () => {
	const draft = async (body: unknown) => {
		const res = await send('POST', '/api/posts', body);
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string; status: string };
	};

	it('creates drafts that only the draft view shows', async () => {
		const post = await draft({ title: 'Soon' });
		expect(post.status).toBe('draft');
		expect((await get(`/api/posts/${post.id}`)).status).toBe(404);
		expect((await (await get('/api/posts')).json()).total).toBe(0);
		expect((await get(`/api/posts/${post.id}?draft=1`)).status).toBe(200);
		expect((await (await get('/api/posts?draft=1')).json()).total).toBe(1);
	});

	it('keeps the published copy until the next publish', async () => {
		const post = await draft({ title: 'One' });
		const published = await (await send('POST', `/api/posts/${post.id}/publish`)).json();
		expect(published).toMatchObject({ status: 'published', title: 'One' });

		const edited = await (await send('PATCH', `/api/posts/${post.id}`, { title: 'Two' })).json();
		expect(edited).toMatchObject({ status: 'changed', title: 'Two' });
		expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'One' });
		// search and sort use the published copy too
		expect((await (await get('/api/posts?q=Two')).json()).total).toBe(0);
		expect((await (await get('/api/posts?q=Two&draft=1')).json()).total).toBe(1);

		await send('POST', `/api/posts/${post.id}/publish`);
		expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'Two' });
	});

	it('publishes in the same request with publish=1', async () => {
		const res = await send('POST', '/api/posts?publish=1', { title: 'Now' });
		const post = await res.json();
		expect(post.status).toBe('published');
		const patched = await send('PATCH', `/api/posts/${post.id}?publish=1`, { title: 'Later' });
		expect((await patched.json()).status).toBe('published');
		expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'Later' });
	});

	it('unpublishes', async () => {
		const post = await create('posts', { title: 'Gone' });
		const res = await send('POST', `/api/posts/${post.id}/unpublish`);
		expect((await res.json()).status).toBe('draft');
		expect((await get(`/api/posts/${post.id}`)).status).toBe(404);
		expect((await send('POST', '/api/posts/missing/publish')).status).toBe(404);
	});

	it('populates relations from the same view', async () => {
		const { id: authorId } = await (await send('POST', '/api/authors', { name: 'Ana' })).json();
		const post = await create('posts', { title: 'Hi', author: authorId });
		// the author is only a draft, so the published post shows no author
		expect((await (await get(`/api/posts/${post.id}?depth=1`)).json()).author).toBeNull();
		expect((await (await get(`/api/posts/${post.id}?depth=1&draft=1`)).json()).author).toMatchObject({
			name: 'Ana',
		});
	});

	it('shows drafts only to users and write keys', async () => {
		const post = await draft({ title: 'Secret' });
		const keyFor = async (access: string) =>
			((await (await send('POST', '/api/keys', { name: access, access })).json()) as { key: string }).key;
		const reader = await keyFor('read');
		const writer = await keyFor('write');

		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, '')).status).toBe(401);
		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, reader)).status).toBe(403);
		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, writer)).status).toBe(200);
		expect((await send('POST', `/api/posts/${post.id}/publish`, undefined, reader)).status).toBe(403);
	});
});

describe('database migration', () => {
	it('publishes the entries of a 0.1 database', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const path = join(dir, 'old.db');
		try {
			const old = new DatabaseSync(path);
			old.exec(`
				CREATE TABLE entries (
					id TEXT PRIMARY KEY, collection TEXT NOT NULL,
					data TEXT NOT NULL CHECK (json_valid(data)),
					created_at TEXT NOT NULL, updated_at TEXT NOT NULL
				);
				INSERT INTO entries VALUES ('p1', 'posts', '{"title":"Old"}', '2026-01-01', '2026-01-02');
			`);
			old.close();

			const db = openDb(path);
			expect(db.prepare('SELECT published, published_at FROM entries').get()).toEqual({
				published: '{"title":"Old"}',
				published_at: '2026-01-02',
			});
			db.close();
			// opening it again changes nothing
			openDb(path).close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('backups', () => {
	it('is not available for an in-memory database', async () => {
		expect((await get('/api/backups')).status).toBe(404);
	});

	it('makes, lists and downloads a backup, for users only', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const db = openDb(join(dir, 'cms.db'));
		try {
			app = await createApp({ config, db });
			token = undefined;
			token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
			await create('posts', { title: 'Saved' });

			expect(await (await get('/api/backups')).json()).toEqual([]);
			const res = await send('POST', '/api/backups');
			expect(res.status).toBe(201);
			const made = (await res.json()) as { name: string; size: number };
			expect(made.name).toMatch(/^brace-.+\.db$/);
			expect(made.size).toBeGreaterThan(0);
			expect(await (await get('/api/backups')).json()).toEqual([expect.objectContaining({ name: made.name })]);

			const download = await get(`/api/backups/${made.name}`);
			expect(download.headers.get('content-disposition')).toContain(made.name);
			const bytes = Buffer.from(await download.arrayBuffer());
			expect(bytes.subarray(0, 15).toString()).toBe('SQLite format 3');
			// a download is in the audit log, as it holds every secret in the database
			const downloads = (await (await get('/api/audit?action=backup.download')).json()).docs;
			expect(downloads).toEqual([
				expect.objectContaining({ action: 'backup.download', collection: 'backups', details: { name: made.name } }),
			]);
			expect(downloads[0].actor).toMatchObject({ type: 'user', name: admin.email });

			// the backup is a working database with the entry in it
			const copy = new DatabaseSync(join(dir, 'backups', made.name));
			expect(copy.prepare('SELECT count(*) AS n FROM entries').get()).toEqual({ n: 1 });
			copy.close();

			expect((await get('/api/backups/..%2Fcms.db')).status).toBe(404);
			const { key } = await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json();
			expect((await send('POST', '/api/backups', undefined, key)).status).toBe(403);
			expect((await send('GET', `/api/backups/${made.name}`, undefined, '')).status).toBe(401);
		} finally {
			db.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('refuses to overwrite a file', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const db = openDb(':memory:');
		try {
			backup(db, join(dir, 'a.db'));
			expect(() => backup(db, join(dir, 'a.db'))).toThrow(/already exists/);
		} finally {
			db.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('slugs, unique fields and custom validation', () => {
	it('fills in a slug from the title, avoiding ones in use', async () => {
		const first = await create('posts', { title: 'Hello, World!' });
		const second = await create('posts', { title: 'Hello world' });
		expect(first.slug).toBe('hello-world');
		expect(second.slug).toBe('hello-world-2');

		// a slug that is set stays, even when the title changes
		const renamed = await (await send('PATCH', `/api/posts/${first.id}`, { title: 'Other' })).json();
		expect(renamed.slug).toBe('hello-world');
		// clearing it makes a new one
		const cleared = await (await send('PATCH', `/api/posts/${first.id}`, { slug: '' })).json();
		expect(cleared.slug).toBe('other');
	});

	it('refuses a slug or unique value that is taken', async () => {
		await create('posts', { title: 'A', slug: 'taken' });
		const res = await send('POST', '/api/posts', { title: 'B', slug: 'taken' });
		expect(res.status).toBe(400);
		expect((await res.json()).issues).toEqual({ slug: ['Another entry already has this value'] });

		const ana = await create('authors', { name: 'Ana', email: 'ana@example.com' });
		const bob = await create('authors', { name: 'Bob' });
		const clash = await send('PATCH', `/api/authors/${bob.id}`, { email: 'ana@example.com' });
		expect((await clash.json()).issues).toEqual({ email: ['Another entry already has this value'] });
		// saving an entry with its own value is fine
		expect((await send('PATCH', `/api/authors/${ana.id}`, { name: 'Ana B' })).status).toBe(200);
	});

	it('runs custom validators on create and update', async () => {
		const custom = defineConfig({
			collections: [
				{
					slug: 'events',
					fields: [
						{ name: 'starts', type: 'datetime', required: true },
						{
							name: 'ends',
							type: 'datetime',
							validate: (value, doc) =>
								value == null || String(value) > String(doc.starts) ? true : 'Must be after the start',
						},
					],
				},
			],
		});
		app = await createApp({ config: custom, db: openDb(':memory:') });
		token = undefined;
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;

		const bad = await send('POST', '/api/events', { starts: '2026-12-01T10:00:00Z', ends: '2026-12-01T09:00:00Z' });
		expect((await bad.json()).issues).toEqual({ ends: ['Must be after the start'] });
		const ok = await (await send('POST', '/api/events', { starts: '2026-12-01T10:00:00+02:00' })).json();
		expect(ok.starts).toBe('2026-12-01T08:00:00.000Z');
		const patched = await send('PATCH', `/api/events/${ok.id}`, { ends: '2026-12-01T07:00:00Z' });
		expect(patched.status).toBe(400);
	});

	it('keeps the unique indexes in step with the config', async () => {
		const db = openDb(':memory:');
		const indexes = () =>
			(
				db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB 'uniq_*'`).all() as {
					name: string;
				}[]
			).map((row) => row.name);
		const withEmail = (unique: boolean) =>
			defineConfig({ collections: [{ slug: 'people', fields: [{ name: 'email', type: 'email', unique }] }] });

		await createApp({ config: withEmail(true), db });
		expect(indexes()).toEqual(['uniq_people_email']);
		await createApp({ config: withEmail(false), db });
		expect(indexes()).toEqual([]);

		const insert = db.prepare(
			`INSERT INTO entries (id, collection, data, created_at, updated_at) VALUES (?, 'people', ?, '', '')`,
		);
		insert.run('a', '{"email":"x@example.com"}');
		insert.run('b', '{"email":"x@example.com"}');
		await expect(() => createApp({ config: withEmail(true), db })).rejects.toThrow(/same value in more than one entry/);
	});
});

describe('groups and arrays', () => {
	it('stores rows with ids and checks relations inside them', async () => {
		const ana = await create('authors', { name: 'Ana' });
		const post = await create('posts', {
			title: 'Nested',
			seo: { title: 'Nested | Blog' },
			credits: [
				{ role: 'Photos', person: ana.id },
				{ id: 'given', role: 'Text' },
			],
		});
		const credits = post.credits as { id: string; role: string }[];
		expect(credits[0].id).toMatch(/^[a-z0-9]{8}$/);
		expect(credits[1].id).toBe('given');

		const deep = await (await get(`/api/posts/${post.id}?depth=1`)).json();
		expect(deep.credits[0].person).toMatchObject({ name: 'Ana' });

		const bad = await send('POST', '/api/posts', { title: 'x', credits: [{ role: 'r', person: 'missing' }] });
		expect((await bad.json()).issues).toEqual({ 'credits.0.person': ['No authors entry with id "missing"'] });
	});
});

describe('singletons', () => {
	beforeEach(async () => {
		const withSettings = defineConfig({
			collections: [
				...config.collections.filter((c) => c.slug !== 'settings'),
				{
					slug: 'settings',
					single: true,
					access: { read: 'public' },
					fields: [
						{ name: 'siteName', type: 'text', required: true },
						{ name: 'tagline', type: 'text' },
					],
				},
			],
		});
		app = await createApp({ config: withSettings, db: openDb(':memory:') });
		token = undefined;
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
	});

	it('is created and changed with PATCH on the collection path', async () => {
		expect((await get('/api/settings?draft=1')).status).toBe(404);
		// the first save needs every required field
		expect((await send('PATCH', '/api/settings', { tagline: 'x' })).status).toBe(400);

		const created = await send('PATCH', '/api/settings', { siteName: 'Example' });
		expect(created.status).toBe(201);
		expect(await created.json()).toMatchObject({ id: 'settings', siteName: 'Example', status: 'draft' });

		const changed = await (await send('PATCH', '/api/settings', { tagline: 'Hello' })).json();
		expect(changed).toMatchObject({ siteName: 'Example', tagline: 'Hello' });
	});

	it('is published like any entry, and read without an id', async () => {
		await send('PATCH', '/api/settings', { siteName: 'Example' });
		expect((await send('GET', '/api/settings', undefined, '')).status).toBe(404);
		expect((await send('POST', '/api/settings/publish')).status).toBe(200);
		expect(await (await send('GET', '/api/settings', undefined, '')).json()).toMatchObject({ siteName: 'Example' });
		expect((await send('POST', '/api/settings/unpublish')).status).toBe(200);
		expect((await send('GET', '/api/settings', undefined, '')).status).toBe(404);
	});

	it('has no item paths', async () => {
		await send('PATCH', '/api/settings', { siteName: 'Example' });
		expect((await send('POST', '/api/settings', { siteName: 'x' })).status).toBe(404);
		expect((await get('/api/settings/settings?draft=1')).status).toBe(404);
		expect((await send('DELETE', '/api/settings/settings')).status).toBe(404);
		// and a normal collection has no singleton paths
		expect((await send('PATCH', '/api/posts', { title: 'x' })).status).toBe(404);
		expect((await send('POST', '/api/posts/publish')).status).toBe(404);
	});
});

/** The first bytes of a PNG: enough for imageInfo, not a picture anyone could open. */
const png = (width: number, height: number) => {
	const bytes = Buffer.alloc(33);
	bytes.writeUInt32BE(0x89504e47, 0);
	bytes.writeUInt32BE(0x0d0a1a0a, 4);
	bytes.writeUInt32BE(13, 8);
	bytes.write('IHDR', 12, 'ascii');
	bytes.writeUInt32BE(width, 16);
	bytes.writeUInt32BE(height, 20);
	return bytes;
};

const jpeg = (width: number, height: number) =>
	Buffer.from([
		0xff,
		0xd8, // start of image
		0xff,
		0xe0,
		0x00,
		0x04,
		0x00,
		0x00, // an APP0 segment to skip
		0xff,
		0xc0,
		0x00,
		0x11,
		0x08,
		height >> 8,
		height & 0xff,
		width >> 8,
		width & 0xff,
		0x03,
		0,
		0,
		0,
		0,
		0,
		0,
		0,
		0,
		0,
	]);

describe('reading files', () => {
	it('finds the type and size of images from their bytes', () => {
		expect(imageInfo(png(640, 480))).toEqual({ mimeType: 'image/png', width: 640, height: 480 });
		expect(imageInfo(jpeg(1200, 800))).toEqual({ mimeType: 'image/jpeg', width: 1200, height: 800 });
		expect(imageInfo(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toEqual({
			mimeType: 'image/svg+xml',
			width: null,
			height: null,
		});
		expect(imageInfo(Buffer.from('%PDF-1.7'))).toBeUndefined();
	});

	it('knows an SVG behind several comments', () => {
		const svg = { mimeType: 'image/svg+xml', width: null, height: null };
		expect(imageInfo(Buffer.from('<!-- a --><!-- b -->\n<svg>'))).toEqual(svg);
		expect(imageInfo(Buffer.from('<?xml version="1.0"?><!--a--> <!--b--><!DOCTYPE svg PUBLIC "x">\n<svg '))).toEqual(
			svg,
		);
		expect(imageInfo(Buffer.from('<!-- a --><!-- b --><p>'))).toBeUndefined();
	});

	it('answers at once for a row of comments that is no SVG', () => {
		// 28 comments took about two seconds, and each further one doubled it: the server answered nobody meanwhile
		const start = performance.now();
		expect(imageInfo(Buffer.from(`${'<!---->'.repeat(28)}x`))).toBeUndefined();
		expect(performance.now() - start).toBeLessThan(200);
	});

	it('makes filenames safe', () => {
		expect(safeFilename('../../etc/passwd')).toBe('passwd');
		expect(safeFilename('C:\\Users\\me\\My Photo (1).JPG')).toBe('My-Photo-1.JPG');
		expect(safeFilename('Снимка.png')).toBe('Снимка.png');
		expect(safeFilename('.htaccess')).toBe('htaccess');
		expect(safeFilename('???')).toBe('file');
	});
});

describe('media library', () => {
	let dir: string;

	beforeEach(async () => {
		dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const small = defineConfig({ ...config, media: { maxSize: 1000 } });
		app = await createApp({ config: small, db: openDb(':memory:'), uploadsDir: dir });
		token = undefined;
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		return () => rmSync(dir, { recursive: true, force: true });
	});

	const upload = (bytes: Buffer, name: string, type: string, as = token, alt?: string) => {
		const form = new FormData();
		form.set('file', new File([new Uint8Array(bytes)], name, { type }));
		if (alt) form.set('alt', alt);
		return app.request('/api/media', {
			method: 'POST',
			body: form,
			headers: as ? { authorization: `Bearer ${as}` } : {},
		});
	};

	it('stores a file and serves it to anyone', async () => {
		const res = await upload(png(64, 32), 'My Photo.png', 'image/png', token, 'A test');
		expect(res.status).toBe(201);
		const file = await res.json();
		expect(file).toMatchObject({
			filename: 'My-Photo.png',
			mimeType: 'image/png',
			width: 64,
			height: 32,
			alt: 'A test',
		});
		expect(file.url).toBe(`/uploads/${file.id}/My-Photo.png`);

		const served = await app.request(file.url);
		expect(served.status).toBe(200);
		expect(served.headers.get('content-type')).toBe('image/png');
		expect(served.headers.get('x-content-type-options')).toBe('nosniff');
		expect(served.headers.get('content-security-policy')).toContain('sandbox');
		expect(Buffer.from(await served.arrayBuffer())).toEqual(png(64, 32));
		expect((await app.request(`/uploads/${file.id}/other.png`)).status).toBe(404);

		expect((await send('GET', '/api/media', undefined, '')).status).toBe(200);
		expect((await (await get('/api/media?type=image/*')).json()).total).toBe(1);
		expect((await (await get('/api/media?type=application/pdf')).json()).total).toBe(0);
	});

	it('trusts the bytes, not the name or the claimed type', async () => {
		// a script claiming to be an image is refused
		const fake = await upload(Buffer.from('<script>alert(1)</script>'), 'x.png', 'image/png');
		expect(fake.status).toBe(400);
		// an HTML file is kept, but only ever sent as a download
		const html = await (await upload(Buffer.from('<p>hi</p>'), 'page.html', 'text/html')).json();
		const served = await app.request(html.url);
		expect(served.headers.get('content-type')).toBe('application/octet-stream');
		expect(served.headers.get('content-disposition')).toMatch(/^attachment/);
		// a JPEG sent as application/octet-stream is still an image
		const photo = await (await upload(jpeg(10, 20), 'photo.bin', 'application/octet-stream')).json();
		expect(photo).toMatchObject({ mimeType: 'image/jpeg', width: 10, height: 20 });
	});

	it('sends an SVG inline only to an <img>, and sandboxed', async () => {
		const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
		const file = await (await upload(svg, 'logo.svg', 'image/svg+xml')).json();
		expect(file.mimeType).toBe('image/svg+xml');
		// opened on its own, as a page, it is a download
		const opened = await app.request(file.url, { headers: { 'sec-fetch-dest': 'document' } });
		expect(opened.headers.get('content-disposition')).toMatch(/^attachment/);
		expect((await app.request(file.url)).headers.get('content-disposition')).toMatch(/^attachment/);
		for (const res of [opened, await app.request(file.url, { headers: { 'sec-fetch-dest': 'image' } })]) {
			expect(res.headers.get('content-type')).toBe('image/svg+xml');
			expect(res.headers.get('x-content-type-options')).toBe('nosniff');
			expect(res.headers.get('content-security-policy')).toMatch(/default-src 'none'.*sandbox/);
			expect(res.headers.get('vary')).toMatch(/sec-fetch-dest/i);
		}
		const image = await app.request(file.url, { headers: { 'sec-fetch-dest': 'image' } });
		expect(image.headers.get('content-disposition')).toMatch(/^inline/);
		// other images stay inline either way
		const photo = await (await upload(png(4, 4), 'p.png', 'image/png')).json();
		expect(
			(await app.request(photo.url, { headers: { 'sec-fetch-dest': 'document' } })).headers.get('content-disposition'),
		).toMatch(/^inline/);
	});

	it('sends baseline security headers on every answer', async () => {
		const photo = await (await upload(png(4, 4), 'p.png', 'image/png')).json();
		for (const res of [
			await get('/api/media'),
			await app.request('/api/auth/status'),
			await app.request('/api/nothing'),
			await app.request(photo.url),
		]) {
			expect(res.headers.get('x-content-type-options'), res.url).toBe('nosniff');
			expect(res.headers.get('referrer-policy'), res.url).toBe('same-origin');
		}
	});

	it('refuses files over the size limit', async () => {
		const res = await upload(Buffer.alloc(2000), 'big.bin', 'application/octet-stream');
		expect(res.status).toBe(413);
	});

	it('lets only writers upload, change and delete', async () => {
		const reader = (await (await send('POST', '/api/keys', { name: 'r', access: 'read' })).json()).key;
		const postsOnly = (
			await (await send('POST', '/api/keys', { name: 'p', access: 'write', collections: ['posts'] })).json()
		).key;
		expect((await upload(png(1, 1), 'a.png', 'image/png', '')).status).toBe(401);
		expect((await upload(png(1, 1), 'a.png', 'image/png', reader)).status).toBe(403);
		expect((await upload(png(1, 1), 'a.png', 'image/png', postsOnly)).status).toBe(403);

		const file = await (await upload(png(1, 1), 'a.png', 'image/png')).json();
		expect((await send('PATCH', `/api/media/${file.id}`, { alt: 'x' }, reader)).status).toBe(403);
		expect((await send('DELETE', `/api/media/${file.id}`, undefined, reader)).status).toBe(403);
	});

	it('changes alt text and the focal point, and deletes', async () => {
		const file = await (await upload(png(100, 100), 'a.png', 'image/png')).json();
		const changed = await send('PATCH', `/api/media/${file.id}`, { alt: ' Sunset ', focalX: 0.25, focalY: 0.75 });
		expect(await changed.json()).toMatchObject({ alt: 'Sunset', focalX: 0.25, focalY: 0.75 });
		expect((await send('PATCH', `/api/media/${file.id}`, { focalX: 2 })).status).toBe(400);

		expect((await send('DELETE', `/api/media/${file.id}`)).status).toBe(204);
		expect((await app.request(file.url)).status).toBe(404);
	});

	it('checks upload fields and fills them in with depth=1', async () => {
		const noAlt = await (await upload(png(10, 10), 'a.png', 'image/png')).json();
		const pdf = await (await upload(Buffer.from('%PDF-1.7'), 'doc.pdf', 'application/pdf')).json();

		const missingAlt = await send('POST', '/api/posts', { title: 'x', cover: noAlt.id });
		expect((await missingAlt.json()).issues).toEqual({ cover: ['a.png needs alt text first'] });
		const wrongType = await send('POST', '/api/posts', { title: 'x', cover: pdf.id });
		expect((await wrongType.json()).issues).toEqual({ cover: ["doc.pdf isn't one of: image/*"] });
		const unknown = await send('POST', '/api/posts', { title: 'x', cover: 'nope' });
		expect((await unknown.json()).issues).toEqual({ cover: ['No file with id "nope"'] });

		await send('PATCH', `/api/media/${noAlt.id}`, { alt: 'A square' });
		const post = await create('posts', { title: 'With cover', cover: noAlt.id });
		const deep = await (await get(`/api/posts/${post.id}?depth=1`)).json();
		expect(deep.cover).toMatchObject({ id: noAlt.id, alt: 'A square', url: noAlt.url });
	});
});

describe('image variants', () => {
	it('reads the query', () => {
		expect(parseVariant({})).toBeUndefined();
		expect(parseVariant({ w: '800' })).toEqual({ width: 800, height: undefined, fit: 'inside', format: undefined });
		expect(parseVariant({ w: '800', h: '600', format: 'webp' })).toEqual({
			width: 800,
			height: 600,
			fit: 'cover',
			format: 'webp',
		});
		expect(parseVariant({ w: '800', h: '600', fit: 'inside' })).toMatchObject({ fit: 'inside' });
		expect(parseVariant({ w: '0' })).toMatch(/whole number/);
		expect(parseVariant({ w: '5000' })).toMatch(/whole number/);
		expect(parseVariant({ w: '1.5' })).toMatch(/whole number/);
		expect(parseVariant({ format: 'gif' })).toMatch(/format/);
		expect(parseVariant({ w: '1', fit: 'fill' })).toMatch(/fit/);
	});

	it('crops around the focal point, inside the image', () => {
		const wide = { width: 2000, height: 1000 };
		const square = { width: 500, height: 500 };
		// a 1000 square cut from the source around the focal point, then resized to 500 x 500
		expect(coverCrop(wide, square, { x: 0.5, y: 0.5 })).toEqual({
			extract: { left: 500, top: 0, width: 1000, height: 1000 },
			resize: { width: 500, height: 500 },
		});
		expect(coverCrop(wide, square, { x: 0.75, y: 0.5 }).extract.left).toBe(1000);
		// a point near the edge doesn't push the box out of the image
		expect(coverCrop(wide, square, { x: 1, y: 0 }).extract).toEqual({ left: 1000, top: 0, width: 1000, height: 1000 });
		expect(coverCrop(wide, square, { x: 0, y: 1 }).extract).toEqual({ left: 0, top: 0, width: 1000, height: 1000 });
	});

	it('serves the original when sharp is not installed, and rejects a bad query', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		try {
			app = await createApp({ config, db: openDb(':memory:'), uploadsDir: dir });
			token = undefined;
			token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
			const form = new FormData();
			form.set('file', new File([new Uint8Array(png(40, 20))], 'a.png', { type: 'image/png' }));
			const file = await (
				await app.request('/api/media', { method: 'POST', body: form, headers: { authorization: `Bearer ${token}` } })
			).json();

			// this repository doesn't install sharp, so the original comes back
			const res = await app.request(`${file.url}?w=10&format=webp`);
			expect(res.status).toBe(200);
			expect(res.headers.get('content-type')).toBe('image/png');
			expect((await app.request(`${file.url}?w=99999`)).status).toBe(400);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('blocks in the API', () => {
	it('stores blocks with ids and fills in relations inside them', async () => {
		const ana = await create('authors', { name: 'Ana' });
		const post = await create('posts', {
			title: 'Built from blocks',
			content: [
				{ blockType: 'hero', heading: 'Welcome' },
				{ blockType: 'quote', text: 'Small is beautiful', by: ana.id },
			],
		});
		const content = post.content as { id: string; blockType: string }[];
		expect(content.map((b) => b.blockType)).toEqual(['hero', 'quote']);
		expect(content.every((b) => /^[a-z0-9]{8}$/.test(b.id))).toBe(true);

		const deep = await (await get(`/api/posts/${post.id}?depth=1`)).json();
		expect(deep.content[1].by).toMatchObject({ name: 'Ana' });

		const bad = await send('POST', '/api/posts', {
			title: 'x',
			content: [{ blockType: 'quote', text: 'q', by: 'missing' }, { blockType: 'video' }],
		});
		expect((await bad.json()).issues).toEqual({
			'content.1.blockType': ['Must be one of these blocks: hero, text, quote'],
		});
		const missing = await send('POST', '/api/posts', {
			title: 'x',
			content: [{ blockType: 'quote', text: 'q', by: 'missing' }],
		});
		expect((await missing.json()).issues).toEqual({ 'content.0.by': ['No authors entry with id "missing"'] });
	});
});

describe('version history', () => {
	type Info = { id: number; kind: string; author: string | null };

	it('keeps a version per save and publish, newest first, with who made it', async () => {
		const post = await create('posts', { title: 'One' }); // saved and published
		await send('PATCH', `/api/posts/${post.id}`, { title: 'Two' });
		const list = (await (await get(`/api/posts/${post.id}/versions`)).json()) as Info[];
		expect(list.map((v) => v.kind)).toEqual(['save', 'publish', 'save']);
		expect(list.every((v) => v.author === admin.email)).toBe(true);

		const oldest = await (await get(`/api/posts/${post.id}/versions/${list[2].id}`)).json();
		expect(oldest.data).toMatchObject({ title: 'One' });
	});

	it('restores a version as the draft, without publishing it', async () => {
		const post = await create('posts', { title: 'One' });
		await send('PATCH', `/api/posts/${post.id}`, { title: 'Two' });
		const list = (await (await get(`/api/posts/${post.id}/versions`)).json()) as Info[];
		const first = list[list.length - 1];

		const res = await send('POST', `/api/posts/${post.id}/versions/${first.id}/restore`);
		// the draft is now the same as the published copy again, so nothing is waiting to go live
		expect(await res.json()).toMatchObject({ title: 'One', status: 'published' });
		const after = (await (await get(`/api/posts/${post.id}/versions`)).json()) as Info[];
		expect(after[0].kind).toBe('restore');
		// the published copy is still the one that was published
		expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'One' });
		expect((await send('POST', `/api/posts/${post.id}/versions/99999/restore`)).status).toBe(404);
	});

	it('shows history only to writers, and forgets it with the entry', async () => {
		const post = await create('posts', { title: 'Secret draft' });
		const reader = (await (await send('POST', '/api/keys', { name: 'r', access: 'read' })).json()).key;
		expect((await send('GET', `/api/posts/${post.id}/versions`, undefined, reader)).status).toBe(403);
		expect((await send('GET', `/api/posts/${post.id}/versions`, undefined, '')).status).toBe(401);

		await send('DELETE', `/api/posts/${post.id}`);
		expect((await get(`/api/posts/${post.id}/versions`)).status).toBe(404);
	});

	it('keeps only the newest versions past the limit', async () => {
		app = await createApp({ config: defineConfig({ ...config, versions: { max: 3 } }), db: openDb(':memory:') });
		token = undefined;
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		const post = await create('posts', { title: '0' });
		for (const title of ['1', '2', '3', '4']) await send('PATCH', `/api/posts/${post.id}`, { title });
		const list = (await (await get(`/api/posts/${post.id}/versions`)).json()) as Info[];
		// the three newest saves, and the version made by publishing, which max doesn't count
		expect(list.map((v) => v.kind)).toEqual(['save', 'save', 'save', 'publish']);
		const newest = await (await get(`/api/posts/${post.id}/versions/${list[0].id}`)).json();
		expect(newest.data.title).toBe('4');
	});
});

describe('autosave', () => {
	it('keeps one version for a run of autosaves, and never publishes', async () => {
		const post = await create('posts', { title: 'Start' });
		for (const title of ['S', 'Sa', 'Sav']) {
			expect((await send('PATCH', `/api/posts/${post.id}?autosave=1&publish=1`, { title })).status).toBe(200);
		}
		const list = (await (await get(`/api/posts/${post.id}/versions`)).json()) as { id: number; kind: string }[];
		expect(list.map((v) => v.kind)).toEqual(['autosave', 'publish', 'save']);
		const kept = await (await get(`/api/posts/${post.id}/versions/${list[0].id}`)).json();
		expect(kept.data.title).toBe('Sav');
		expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'Start' });

		// a real save ends the run; the next autosave starts a new version
		await send('PATCH', `/api/posts/${post.id}`, { title: 'Saved' });
		await send('PATCH', `/api/posts/${post.id}?autosave=1`, { title: 'Saved!' });
		const after = (await (await get(`/api/posts/${post.id}/versions`)).json()) as { kind: string }[];
		expect(after.map((v) => v.kind)).toEqual(['autosave', 'save', 'autosave', 'publish', 'save']);
	});

	it('refuses an invalid autosave like any save', async () => {
		const post = await create('posts', { title: 'Start' });
		const res = await send('PATCH', `/api/posts/${post.id}?autosave=1`, { title: '' });
		expect(res.status).toBe(400);
	});
});

describe('webhooks', () => {
	type Call = { url: string; headers: Record<string, string>; body: string };
	let calls: Call[];
	let answer: number;

	beforeEach(async () => {
		calls = [];
		answer = 200;
		const webhookFetch = (async (url: string, init: RequestInit) => {
			calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
			return new Response(null, { status: answer });
		}) as unknown as typeof fetch;
		app = await createApp({ config, db: openDb(':memory:'), webhookFetch });
		token = undefined;
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
	});

	/** Waits until the receiver has had this many calls. */
	const settle = (count: number) => vi.waitFor(() => expect(calls).toHaveLength(count));
	/** A call that must not happen cannot be waited for: this gives a wrong one the time to show up. */
	const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
	/** The log of a webhook is written after the call returns. */
	const deliveries = async (id: string, status: string) => {
		let rows: { id: string; status: string; nextAttemptAt: string }[] = [];
		await vi.waitFor(async () => {
			rows = await (await get(`/api/webhooks/${id}/deliveries`)).json();
			expect(rows[0]?.status).toBe(status);
		});
		return rows;
	};

	const hook = async (events: string[]) => {
		const res = await send('POST', '/api/webhooks', { name: 'Site', url: 'https://example.com/hook', events });
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string; secret: string };
	};

	it('calls a webhook on publish, signed, and logs the try', async () => {
		const { id, secret } = await hook(['entry.publish', 'entry.delete']);
		const post = await create('posts', { title: 'Hello' });
		await settle(1);

		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call.headers['x-brace-event']).toBe('entry.publish');
		expect(call.headers['x-brace-signature']).toBe(sign(secret, call.body));
		expect(JSON.parse(call.body)).toMatchObject({
			event: 'entry.publish',
			collection: 'posts',
			id: post.id,
			entry: { title: 'Hello' },
		});

		const log = await deliveries(id, 'success');
		expect(log[0]).toMatchObject({
			event: 'entry.publish',
			status: 'success',
			attempts: [{ statusCode: 200, error: null }],
		});

		// a draft save isn't an event; a delete is
		await send('PATCH', `/api/posts/${post.id}`, { title: 'Draft' });
		await send('DELETE', `/api/posts/${post.id}`);
		await settle(2);
		expect(calls.map((c) => c.headers['x-brace-event'])).toEqual(['entry.publish', 'entry.delete']);
	});

	it('only calls enabled webhooks for their events', async () => {
		const { id } = await hook(['entry.unpublish']);
		await create('posts', { title: 'x' });
		await flush();
		expect(calls).toHaveLength(0);
		await send('PATCH', `/api/webhooks/${id}`, { events: ['entry.publish'], enabled: false });
		await create('posts', { title: 'y' });
		await flush();
		expect(calls).toHaveLength(0);
	});

	it('schedules a retry when the receiver fails, and can resend', async () => {
		const { id } = await hook(['entry.publish']);
		answer = 500;
		await create('posts', { title: 'x' });
		await settle(1);
		const [delivery] = await deliveries(id, 'pending');
		expect(delivery).toMatchObject({ status: 'pending', attempts: [{ statusCode: 500, error: 'HTTP 500' }] });
		const wait = Date.parse(delivery.nextAttemptAt) - Date.now();
		expect(wait).toBeGreaterThan(50_000);
		expect(wait).toBeLessThanOrEqual(60_000);

		answer = 204;
		expect((await send('POST', `/api/webhooks/deliveries/${delivery.id}/resend`)).status).toBe(202);
		await settle(2);
		const log = await deliveries(id, 'success');
		expect(log[0]).toMatchObject({ status: 'success' });
		expect(calls).toHaveLength(2);
	});

	it('sends a ping, checks input, and is for users only', async () => {
		const { id } = await hook(['entry.publish']);
		expect((await send('POST', `/api/webhooks/${id}/test`)).status).toBe(202);
		await settle(1);
		expect(calls[0].headers['x-brace-event']).toBe('ping');

		const bad = await send('POST', '/api/webhooks', { name: '', url: 'ftp://x', events: ['nope'] });
		expect(Object.keys((await bad.json()).issues).sort()).toEqual(['events.0', 'name', 'url']);
		const key = (await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json()).key;
		expect((await send('GET', '/api/webhooks', undefined, key)).status).toBe(403);
	});
});

describe('a required text of nothing but spaces', () => {
	it('is refused on create and on update, and a text with spaces around it is kept as typed', async () => {
		const made = await send('POST', '/api/posts', { title: '     ' });
		expect(made.status).toBe(400);
		expect(await made.json()).toMatchObject({ error: 'invalid', issues: { title: ['Required'] } });
		expect((await send('POST', '/api/authors', { name: '  ' })).status).toBe(400);

		const post = await (await send('POST', '/api/posts', { title: '  Kept  ' })).json();
		expect(post.title).toBe('  Kept  ');
		const changed = await send('PATCH', `/api/posts/${post.id}`, { title: ' \t ' });
		expect(changed.status).toBe(400);
		expect(await changed.json()).toMatchObject({ issues: { title: ['Required'] } });
	});
});

describe('scheduled publishing', () => {
	const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

	it('publishes and unpublishes at the set time', async () => {
		const res = await send('POST', '/api/posts', { title: 'Later' });
		const post = await res.json();
		const scheduled = await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(150) });
		expect(scheduled.status).toBe(201);
		expect(await scheduled.json()).toMatchObject({ action: 'publish', author: admin.email });
		expect((await get(`/api/posts/${post.id}`)).status).toBe(404);

		await vi.waitFor(async () => expect((await get(`/api/posts/${post.id}`)).status).toBe(200), { timeout: 5000 });
		expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'Later' });
		expect(await (await get(`/api/posts/${post.id}/schedule`)).json()).toEqual([]);
		const history = (await (await get(`/api/posts/${post.id}/versions`)).json()) as { kind: string; author: string }[];
		expect(history[0]).toMatchObject({ kind: 'publish', author: `Scheduled by ${admin.email}` });

		await send('POST', `/api/posts/${post.id}/schedule`, { action: 'unpublish', at: soon(150) });
		await vi.waitFor(async () => expect((await get(`/api/posts/${post.id}`)).status).toBe(404), { timeout: 5000 });
	});

	it('replaces, lists and cancels', async () => {
		const post = await (await send('POST', '/api/posts', { title: 'x' })).json();
		await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(3600_000) });
		const second = await (
			await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(7200_000) })
		).json();
		expect(await (await get(`/api/posts/${post.id}/schedule`)).json()).toEqual([second]);
		expect(await (await get('/api/schedules')).json()).toEqual([second]);

		expect((await send('DELETE', `/api/posts/${post.id}/schedule/${second.id}`)).status).toBe(204);
		expect(await (await get('/api/schedules')).json()).toEqual([]);
	});

	it('refuses a time in the past, and readers', async () => {
		const post = await (await send('POST', '/api/posts', { title: 'x' })).json();
		const past = await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(-1000) });
		expect((await past.json()).issues).toEqual({ at: ['Must be in the future'] });
		const reader = (await (await send('POST', '/api/keys', { name: 'r', access: 'read' })).json()).key;
		expect(
			(await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(1000) }, reader)).status,
		).toBe(403);
		expect((await send('GET', '/api/schedules', undefined, reader)).status).toBe(403);
	});
});

describe('releases', () => {
	const draft = async (title: string) => (await (await send('POST', '/api/posts', { title })).json()) as { id: string };
	const release = async (name: string) =>
		(await (await send('POST', '/api/releases', { name })).json()) as { id: string };

	it('publishes and unpublishes several entries together', async () => {
		const a = await draft('A');
		const b = await draft('B');
		const live = await create('posts', { title: 'Old' });
		const r = await release('Spring launch');
		for (const [id, action] of [
			[a.id, 'publish'],
			[b.id, 'publish'],
			[live.id, 'unpublish'],
		] as const) {
			expect((await send('POST', `/api/releases/${r.id}/items`, { collection: 'posts', id, action })).status).toBe(201);
		}
		const detail = await (await get(`/api/releases/${r.id}`)).json();
		expect(detail.items.map((i: { entry: { title: string } }) => i.entry.title)).toEqual(['A', 'B', 'Old']);
		expect(await (await get(`/api/posts/${a.id}/releases`)).json()).toEqual([
			expect.objectContaining({ id: r.id, action: 'publish' }),
		]);

		const res = await send('POST', `/api/releases/${r.id}/publish`);
		expect(await res.json()).toMatchObject({ status: 'published' });
		expect((await get(`/api/posts/${a.id}`)).status).toBe(200);
		expect((await get(`/api/posts/${b.id}`)).status).toBe(200);
		expect((await get(`/api/posts/${live.id}`)).status).toBe(404);
		const history = (await (await get(`/api/posts/${a.id}/versions`)).json()) as { author: string }[];
		expect(history[0].author).toBe('Release: Spring launch');

		// a published release is a record: no more changes, no deleting
		expect((await send('POST', `/api/releases/${r.id}/publish`)).status).toBe(409);
		expect(
			(await send('POST', `/api/releases/${r.id}/items`, { collection: 'posts', id: a.id, action: 'publish' })).status,
		).toBe(409);
		expect((await send('DELETE', `/api/releases/${r.id}`)).status).toBe(409);
	});

	it('publishes at its scheduled time', async () => {
		const a = await draft('Timed');
		const r = await release('Timed');
		await send('POST', `/api/releases/${r.id}/items`, { collection: 'posts', id: a.id, action: 'publish' });
		const at = new Date(Date.now() + 150).toISOString();
		expect((await send('POST', `/api/releases/${r.id}/schedule`, { at })).status).toBe(200);
		await vi.waitFor(
			async () =>
				expect(await (await get(`/api/releases/${r.id}`)).json()).toMatchObject({
					status: 'published',
					scheduledAt: null,
				}),
			{ timeout: 5000 },
		);
		expect(await (await get(`/api/releases/${r.id}`)).json()).toMatchObject({ status: 'published', scheduledAt: null });
		expect((await get(`/api/posts/${a.id}`)).status).toBe(200);
	});

	it('changes an item, removes items and refuses unknown entries', async () => {
		const a = await draft('A');
		const r = await release('R');
		await send('POST', `/api/releases/${r.id}/items`, { collection: 'posts', id: a.id, action: 'publish' });
		await send('POST', `/api/releases/${r.id}/items`, { collection: 'posts', id: a.id, action: 'unpublish' });
		expect((await (await get(`/api/releases/${r.id}`)).json()).items).toEqual([
			expect.objectContaining({ entryId: a.id, action: 'unpublish' }),
		]);
		expect((await send('DELETE', `/api/releases/${r.id}/items/posts/${a.id}`)).status).toBe(204);
		const bad = await send('POST', `/api/releases/${r.id}/items`, {
			collection: 'posts',
			id: 'nope',
			action: 'publish',
		});
		expect(bad.status).toBe(400);
		expect((await send('DELETE', `/api/releases/${r.id}`)).status).toBe(204);
		const key = (await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json()).key;
		expect((await send('GET', '/api/releases', undefined, key)).status).toBe(403);
	});
});

describe('preview links', () => {
	it('gives a link with a token that reads drafts and nothing more', async () => {
		const res = await send('POST', '/api/posts', { title: 'Coming soon' });
		const post = await res.json();
		const link = await send('POST', `/api/posts/${post.id}/preview`);
		expect(link.status).toBe(200);
		const { url, token, expiresAt } = await link.json();
		expect(url).toBe(`http://localhost:5173/blog/coming-soon?preview=${token}`);
		expect(token).toMatch(/^bp_[\w-]+\.[\w-]+$/);
		expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(3500_000);

		// draft of the scoped entry only, not other entries or collections
		expect(await (await send('GET', `/api/posts/${post.id}?draft=1`, undefined, token)).json()).toMatchObject({
			title: 'Coming soon',
		});
		const other = await (await send('POST', '/api/posts', { title: 'Other draft' })).json();
		expect((await send('GET', `/api/posts/${other.id}?draft=1`, undefined, token)).status).toBe(403);
		const author = await (await send('POST', '/api/authors', { name: 'Draft author' })).json();
		expect((await send('GET', `/api/authors/${author.id}?draft=1`, undefined, token)).status).toBe(403);
		// and nothing else
		expect((await send('PATCH', `/api/posts/${post.id}`, { title: 'x' }, token)).status).toBe(403);
		expect((await send('POST', `/api/posts/${post.id}/publish`, undefined, token)).status).toBe(403);
		expect((await send('GET', `/api/posts/${post.id}/versions`, undefined, token)).status).toBe(403);
		expect((await send('POST', `/api/posts/${post.id}/preview`, undefined, token)).status).toBe(403);
		expect((await send('GET', '/api/keys', undefined, token)).status).toBe(403);
	});

	it('refuses a changed, expired or foreign token', async () => {
		const post = await (await send('POST', '/api/posts', { title: 'x' })).json();
		const { token } = await (await send('POST', `/api/posts/${post.id}/preview`)).json();
		const [payload, sig] = token.slice(3).split('.');
		const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
		const later = `bp_${Buffer.from(JSON.stringify({ ...claims, exp: Number(claims.exp) + 3600_000 })).toString('base64url')}.${sig}`;
		const expired = `bp_${Buffer.from(JSON.stringify({ ...claims, exp: Date.now() - 1000 })).toString('base64url')}.${sig}`;
		for (const bad of [later, expired, 'bp_123.abc']) {
			expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, bad)).status).toBe(401);
		}
	});

	it('is only for collections with a preview function', async () => {
		const author = await (await send('POST', '/api/authors', { name: 'x' })).json();
		expect((await send('POST', `/api/authors/${author.id}/preview`)).status).toBe(404);
		const listed = (await (await get('/api/collections')).json()) as { slug: string; preview?: boolean }[];
		expect(listed.find((c) => c.slug === 'posts')?.preview).toBe(true);
		expect(listed.find((c) => c.slug === 'authors')?.preview).toBeUndefined();
	});
});

describe('users and roles', () => {
	const password = 'long enough';

	/** Invites someone with a role, accepts the invite, and returns their session token. */
	const joinAs = async (email: string, role: string) => {
		const invite = await send('POST', '/api/users/invites', { email, role });
		expect(invite.status).toBe(201);
		const { token: link } = await invite.json();
		const res = await send('POST', `/api/auth/invite/${link}`, { password }, '');
		expect(res.status).toBe(201);
		return (await res.json()).token as string;
	};

	const upload = (as: string) => {
		const form = new FormData();
		form.set('file', new File([new Uint8Array([1, 2, 3])], 'a.bin'));
		return app.request('/api/media', { method: 'POST', body: form, headers: { authorization: `Bearer ${as}` } });
	};

	it('invites a user, who picks a password with a link that works once', async () => {
		const invite = await (
			await send('POST', '/api/users/invites', { email: ' Ana@Example.com ', role: 'editor' })
		).json();
		expect(invite).toMatchObject({ email: 'ana@example.com', role: 'editor', reset: false, createdBy: admin.email });

		const listed = await (await get('/api/users')).json();
		expect(listed.users.map((u: { email: string; role: string }) => [u.email, u.role])).toEqual([
			[admin.email, 'admin'],
		]);
		expect(listed.invites).toHaveLength(1);
		expect(listed.invites[0].token).toBeUndefined();
		expect(listed.roles.map((r: { name: string }) => r.name)).toEqual(['admin', 'editor', 'author']);

		expect(await (await send('GET', `/api/auth/invite/${invite.token}`, undefined, '')).json()).toEqual({
			email: 'ana@example.com',
			role: 'editor',
			reset: false,
		});
		expect((await send('POST', `/api/auth/invite/${invite.token}`, { password: 'short' }, '')).status).toBe(400);
		const joined = await send('POST', `/api/auth/invite/${invite.token}`, { password }, '');
		expect(joined.status).toBe(201);
		const { token: session, user } = await joined.json();
		expect(user).toMatchObject({ email: 'ana@example.com', role: 'editor' });
		expect((await send('GET', '/api/auth/me', undefined, session)).status).toBe(200);

		// used up
		expect((await send('GET', `/api/auth/invite/${invite.token}`, undefined, '')).status).toBe(404);
		expect((await send('POST', `/api/auth/invite/${invite.token}`, { password }, '')).status).toBe(404);
		expect((await send('POST', '/api/auth/login', { email: 'ana@example.com', password }, '')).status).toBe(200);
	});

	it('checks invites', async () => {
		const taken = await send('POST', '/api/users/invites', { email: admin.email, role: 'editor' });
		expect((await taken.json()).issues.email).toBeDefined();
		const role = await send('POST', '/api/users/invites', { email: 'x@example.com', role: 'owner' });
		expect((await role.json()).issues.role).toEqual(['Unknown role']);
		expect((await send('GET', '/api/auth/invite/nope', undefined, '')).status).toBe(404);

		// a second invite for the same email replaces the first
		const first = await (await send('POST', '/api/users/invites', { email: 'x@example.com', role: 'author' })).json();
		await send('POST', '/api/users/invites', { email: 'x@example.com', role: 'editor' });
		expect((await send('GET', `/api/auth/invite/${first.token}`, undefined, '')).status).toBe(404);
		const { invites } = await (await get('/api/users')).json();
		expect(invites.map((i: { role: string }) => i.role)).toEqual(['editor']);
		expect((await send('DELETE', `/api/users/invites/${invites[0].id}`)).status).toBe(204);
		expect((await (await get('/api/users')).json()).invites).toEqual([]);
	});

	it('refuses an expired invite', async () => {
		const db = openDb(':memory:');
		app = await createApp({ config, db });
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		const invite = await (await send('POST', '/api/users/invites', { email: 'x@example.com', role: 'author' })).json();
		db.prepare('UPDATE invites SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
		expect((await send('POST', `/api/auth/invite/${invite.token}`, { password }, '')).status).toBe(404);
		// and it is no longer listed
		expect((await (await get('/api/users')).json()).invites).toEqual([]);
	});

	it('resets a password with a new link, ending the old sessions', async () => {
		const old = await joinAs('ana@example.com', 'author');
		const { users } = await (await get('/api/users')).json();
		const ana = users.find((u: { email: string }) => u.email === 'ana@example.com');
		const reset = await (await send('POST', `/api/users/${ana.id}/reset`)).json();
		expect(reset).toMatchObject({ email: 'ana@example.com', reset: true });

		const res = await send('POST', `/api/auth/invite/${reset.token}`, { password: 'a new password' }, '');
		expect(res.status).toBe(200);
		expect((await res.json()).user).toEqual({ id: ana.id, email: 'ana@example.com', role: 'author' });
		expect((await send('GET', '/api/auth/me', undefined, old)).status).toBe(401);
		expect((await send('POST', '/api/auth/login', { email: 'ana@example.com', password }, '')).status).toBe(401);
		const login = await send('POST', '/api/auth/login', { email: 'ana@example.com', password: 'a new password' }, '');
		expect(login.status).toBe(200);
	});

	it('changes roles and removes users, but keeps one admin', async () => {
		const me = (await (await get('/api/auth/me')).json()).user;
		expect(me.role).toBe('admin');
		expect((await send('PATCH', `/api/users/${me.id}`, { role: 'editor' })).status).toBe(409);
		expect((await send('DELETE', `/api/users/${me.id}`)).status).toBe(409);
		expect((await send('PATCH', `/api/users/${me.id}`, { role: 'owner' })).status).toBe(400);

		const other = await joinAs('bo@example.com', 'editor');
		const bo = (await (await send('GET', '/api/auth/me', undefined, other)).json()).user;
		expect(await (await send('PATCH', `/api/users/${bo.id}`, { role: 'admin' })).json()).toMatchObject({
			role: 'admin',
		});
		expect((await send('PATCH', `/api/users/${me.id}`, { role: 'editor' })).status).toBe(200);
		// now only bo is an admin, and my session has my new role at once
		expect((await get('/api/users')).status).toBe(403);
		expect((await send('DELETE', `/api/users/${me.id}`, undefined, other)).status).toBe(204);
		expect((await get('/api/auth/me')).status).toBe(401);
		expect((await send('DELETE', `/api/users/${me.id}`, undefined, other)).status).toBe(404);
	});

	it('lets only admins manage users, keys, webhooks and backups', async () => {
		const editor = await joinAs('ed@example.com', 'editor');
		for (const path of ['/api/users', '/api/keys', '/api/webhooks', '/api/backups']) {
			expect((await send('GET', path, undefined, editor)).status).toBe(403);
		}
		const key = (await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json()).key;
		expect((await send('GET', '/api/users', undefined, key)).status).toBe(403);
		expect((await send('GET', '/api/users', undefined, '')).status).toBe(401);
	});

	it('lets an editor do anything with content', async () => {
		const editor = await joinAs('ed@example.com', 'editor');
		const post = await (await send('POST', '/api/posts?publish=1', { title: 'Mine' }, editor)).json();
		expect(post).toMatchObject({ status: 'published' });
		const theirs = await create('posts', { title: 'Theirs' });
		expect((await send('PATCH', `/api/posts/${theirs.id}?publish=1`, { title: 'Edited' }, editor)).status).toBe(200);
		expect((await send('DELETE', `/api/posts/${theirs.id}`, undefined, editor)).status).toBe(204);
		expect((await send('GET', '/api/releases', undefined, editor)).status).toBe(200);
	});

	it('lets an author write drafts of their own, and nothing more', async () => {
		const author = await joinAs('au@example.com', 'author');
		const me = await (await send('GET', '/api/auth/me', undefined, author)).json();
		expect(me.permissions.collections.posts).toEqual({
			read: true,
			create: true,
			update: 'own',
			delete: 'own',
			publish: false,
		});
		expect(me.permissions).toMatchObject({ media: true, releases: false, admin: false });

		expect((await send('POST', '/api/posts?publish=1', { title: 'x' }, author)).status).toBe(403);
		const mine = await (await send('POST', '/api/posts', { title: 'Mine' }, author)).json();
		expect(mine.createdBy).toBe(me.user.id);
		expect((await send('PATCH', `/api/posts/${mine.id}?autosave=1`, { title: 'Mine, again' }, author)).status).toBe(
			200,
		);
		expect((await send('PATCH', `/api/posts/${mine.id}?publish=1`, { title: 'x' }, author)).status).toBe(403);
		expect((await send('POST', `/api/posts/${mine.id}/publish`, undefined, author)).status).toBe(403);
		const at = new Date(Date.now() + 60_000).toISOString();
		expect((await send('POST', `/api/posts/${mine.id}/schedule`, { action: 'publish', at }, author)).status).toBe(403);
		expect((await send('GET', `/api/posts/${mine.id}/versions`, undefined, author)).status).toBe(200);
		expect((await send('GET', '/api/releases', undefined, author)).status).toBe(403);

		const theirs = await create('posts', { title: 'Theirs' });
		expect((await send('GET', `/api/posts/${theirs.id}?draft=1`, undefined, author)).status).toBe(200);
		expect((await send('PATCH', `/api/posts/${theirs.id}`, { title: 'x' }, author)).status).toBe(403);
		expect((await send('DELETE', `/api/posts/${theirs.id}`, undefined, author)).status).toBe(403);
		const versions = await (await get(`/api/posts/${theirs.id}/versions`)).json();
		const restore = await send('POST', `/api/posts/${theirs.id}/versions/${versions[0].id}/restore`, undefined, author);
		expect(restore.status).toBe(403);

		// once an editor publishes it, the author can still edit the draft, but not delete it
		expect((await send('POST', `/api/posts/${mine.id}/publish`)).status).toBe(200);
		expect((await send('PATCH', `/api/posts/${mine.id}`, { title: 'Changed' }, author)).status).toBe(200);
		expect((await send('DELETE', `/api/posts/${mine.id}`, undefined, author)).status).toBe(403);
		await send('POST', `/api/posts/${mine.id}/unpublish`);
		expect((await send('DELETE', `/api/posts/${mine.id}`, undefined, author)).status).toBe(204);
	});

	it('gives a role of your own only what it lists', async () => {
		const custom = defineConfig({
			...config,
			roles: { translator: { label: 'Translator', collections: { posts: ['update'] } } },
		});
		app = await createApp({ config: custom, db: openDb(':memory:') });
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		const post = await create('posts', { title: 'Hello' });
		const author = await create('authors', { name: 'Ana' });
		const translator = await joinAs('tr@example.com', 'translator');

		const listed = (await (await send('GET', '/api/collections', undefined, translator)).json()) as { slug: string }[];
		expect(listed.map((c) => c.slug)).toEqual(['posts']);
		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, translator)).status).toBe(200);
		expect((await send('PATCH', `/api/posts/${post.id}`, { title: 'Hallo' }, translator)).status).toBe(200);
		expect((await send('POST', '/api/posts', { title: 'x' }, translator)).status).toBe(403);
		expect((await send('DELETE', `/api/posts/${post.id}`, undefined, translator)).status).toBe(403);
		expect((await send('POST', `/api/posts/${post.id}/publish`, undefined, translator)).status).toBe(403);
		expect((await send('GET', `/api/authors/${author.id}`, undefined, translator)).status).toBe(403);
		expect((await send('GET', '/api/settings', undefined, translator)).status).toBe(403);
		// with depth=1, a relation into a collection the role can't read stays an id
		await send('PATCH', `/api/posts/${post.id}?publish=1`, { author: author.id });
		const read = await (await send('GET', `/api/posts/${post.id}?depth=1`, undefined, translator)).json();
		expect(read.author).toBe(author.id);
		expect((await upload(translator)).status).toBe(403);
	});

	it('makes the users of an older database admins', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const path = join(dir, 'old.db');
		try {
			const old = new DatabaseSync(path);
			old.exec(`
				CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
				INSERT INTO users VALUES ('u1', 'old@example.com', 'x', '2026-01-01');
				CREATE TABLE entries (
					id TEXT PRIMARY KEY, collection TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL, published TEXT, published_at TEXT
				);
				INSERT INTO entries VALUES ('p1', 'posts', '{"title":"Old"}', '2026-01-01', '2026-01-02', NULL, NULL);
			`);
			old.close();
			const db = openDb(path);
			expect(db.prepare('SELECT role FROM users').get()).toEqual({ role: 'admin' });
			expect(db.prepare('SELECT created_by FROM entries').get()).toEqual({ created_by: null });
			db.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('access rules', () => {
	const password = 'long enough';
	const ruled = defineConfig({
		...config,
		collections: config.collections.map((collection): Collection => {
			if (collection.slug === 'settings')
				return { ...collection, access: { read: ({ user }) => user?.role === 'admin' } };
			if (collection.slug === 'authors') {
				return {
					...collection,
					fields: collection.fields.map((f) =>
						f.name === 'email' ? { ...f, access: { read: ({ user }) => user !== null } } : f,
					),
				};
			}
			return {
				...collection,
				access: {
					read: 'public',
					create: ({ data }) => data.title !== 'Forbidden',
					update: ({ user, doc }) => user?.role !== 'editor' || doc.featured !== true,
					delete: ({ key }) => key === null,
					publish: ({ user, key }) => user?.role === 'admin' || key !== null,
				},
				fields: collection.fields.map((f) =>
					f.name === 'readingTime'
						? {
								...f,
								access: { read: ({ user }) => user?.role !== 'author', update: ({ user }) => user?.role === 'admin' },
							}
						: f,
				),
			};
		}),
	});

	const joinAs = async (email: string, role: string) => {
		const { token: link } = await (await send('POST', '/api/users/invites', { email, role })).json();
		return (await (await send('POST', `/api/auth/invite/${link}`, { password }, '')).json()).token as string;
	};

	beforeEach(async () => {
		app = await createApp({ config: ruled, db: openDb(':memory:') });
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
	});

	it('narrows what a role may do with an entry', async () => {
		const editor = await joinAs('ed@example.com', 'editor');
		expect((await send('POST', '/api/posts', { title: 'Forbidden' })).status).toBe(403);

		const plain = await (await send('POST', '/api/posts', { title: 'Plain' }, editor)).json();
		const featured = await create('posts', { title: 'Featured', featured: true });
		expect((await send('PATCH', `/api/posts/${plain.id}`, { title: 'Edited' }, editor)).status).toBe(200);
		expect((await send('PATCH', `/api/posts/${featured.id}`, { title: 'Edited' }, editor)).status).toBe(403);
		const versions = await (await get(`/api/posts/${featured.id}/versions`)).json();
		expect(
			(await send('POST', `/api/posts/${featured.id}/versions/${versions[0].id}/restore`, undefined, editor)).status,
		).toBe(403);

		// only admins publish, here
		expect((await send('POST', `/api/posts/${plain.id}/publish`, undefined, editor)).status).toBe(403);
		expect((await send('PATCH', `/api/posts/${plain.id}?publish=1`, { title: 'x' }, editor)).status).toBe(403);
		expect((await send('POST', '/api/posts?publish=1', { title: 'New' }, editor)).status).toBe(403);
		const at = new Date(Date.now() + 60_000).toISOString();
		expect((await send('POST', `/api/posts/${plain.id}/schedule`, { action: 'publish', at }, editor)).status).toBe(403);
		expect((await send('POST', `/api/posts/${plain.id}/publish`)).status).toBe(200);

		// no deleting with a key, even a write key
		const key = (await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json()).key;
		expect((await send('DELETE', `/api/posts/${plain.id}`, undefined, key)).status).toBe(403);
		expect((await send('DELETE', `/api/posts/${plain.id}`, undefined, editor)).status).toBe(204);
	});

	it('hides a collection whose read rule fails, from everything', async () => {
		const editor = await joinAs('ed@example.com', 'editor');
		await send('PATCH', '/api/settings?publish=1', { siteName: 'Site' });
		expect((await send('GET', '/api/settings', undefined, editor)).status).toBe(403);
		expect((await send('GET', '/api/settings?draft=1', undefined, editor)).status).toBe(403);
		expect((await send('PATCH', '/api/settings', { siteName: 'x' }, editor)).status).toBe(403);
		expect((await send('GET', '/api/settings', undefined, '')).status).toBe(401);
		const listed = (await (await send('GET', '/api/collections', undefined, editor)).json()) as { slug: string }[];
		expect(listed.map((c) => c.slug)).toEqual(['authors', 'posts']);
		expect((await get('/api/settings')).status).toBe(200);
		// a preview token for another collection does not bypass settings' read rule
		const post = await create('posts', { title: 'x' });
		const { token: previewToken } = await (await send('POST', `/api/posts/${post.id}/preview`)).json();
		expect((await send('GET', '/api/settings?draft=1', undefined, previewToken)).status).toBe(403);
	});

	it('leaves out fields the caller may not read, in every response', async () => {
		const author = await create('authors', { name: 'Ana', email: 'ana@example.com' });
		const post = await create('posts', { title: 'x', author: author.id, readingTime: 5 });
		const reader = (await (await send('POST', '/api/keys', { name: 'r', access: 'read' })).json()).key;

		for (const as of [reader]) {
			const one = await (await send('GET', `/api/authors/${author.id}`, undefined, as)).json();
			expect(one).toMatchObject({ name: 'Ana' });
			expect(one.email).toBeUndefined();
			const list = await (await send('GET', '/api/authors', undefined, as)).json();
			expect(list.docs[0].email).toBeUndefined();
			const filled = await (await send('GET', `/api/posts/${post.id}?depth=1`, undefined, as)).json();
			expect(filled.author).toMatchObject({ name: 'Ana' });
			expect(filled.author.email).toBeUndefined();
		}
		expect((await (await get(`/api/authors/${author.id}`)).json()).email).toBe('ana@example.com');

		const writer = await joinAs('au@example.com', 'author');
		const draft = await (await send('GET', `/api/posts/${post.id}?draft=1`, undefined, writer)).json();
		expect(draft.title).toBe('x');
		expect(draft).not.toHaveProperty('readingTime');
		const versions = await (await send('GET', `/api/posts/${post.id}/versions`, undefined, writer)).json();
		const version = await (
			await send('GET', `/api/posts/${post.id}/versions/${versions[0].id}`, undefined, writer)
		).json();
		expect(version.data).not.toHaveProperty('readingTime');
		expect(version.data.title).toBe('x');
	});

	it('ignores values sent for fields the caller may not change', async () => {
		const editor = await joinAs('ed@example.com', 'editor');
		const post = await create('posts', { title: 'x', readingTime: 5 });
		const changed = await (await send('PATCH', `/api/posts/${post.id}`, { title: 'y', readingTime: 9 }, editor)).json();
		expect(changed).toMatchObject({ title: 'y', readingTime: 5 });
		const made = await (await send('POST', '/api/posts', { title: 'z', readingTime: 9 }, editor)).json();
		expect(made.readingTime).toBeUndefined();

		// restoring keeps the current value of a field the caller can't change
		await send('PATCH', `/api/posts/${post.id}`, { readingTime: 7 });
		const versions = await (await get(`/api/posts/${post.id}/versions`)).json();
		const first = versions.at(-1);
		const restored = await (
			await send('POST', `/api/posts/${post.id}/versions/${first.id}/restore`, undefined, editor)
		).json();
		expect(restored).toMatchObject({ title: 'x', readingTime: 7 });

		// a field the author can't read is kept when the author saves
		const author = await joinAs('au@example.com', 'author');
		const own = await (await send('POST', '/api/posts', { title: 'Mine' }, author)).json();
		await send('PATCH', `/api/posts/${own.id}`, { readingTime: 3 });
		await send('PATCH', `/api/posts/${own.id}`, { title: 'Mine, again', readingTime: null }, author);
		expect((await (await get(`/api/posts/${own.id}?draft=1`)).json()).readingTime).toBe(3);
	});

	it('says what the caller may do with an entry', async () => {
		const editor = await joinAs('ed@example.com', 'editor');
		const featured = await create('posts', { title: 'Featured', featured: true });
		expect(await (await send('GET', `/api/posts/${featured.id}/access`, undefined, editor)).json()).toMatchObject({
			create: false,
			update: false,
			delete: true,
			publish: false,
			fields: { title: { read: true, update: true }, readingTime: { read: true, update: false } },
		});
		expect(await (await get(`/api/posts/${featured.id}/access`)).json()).toMatchObject({
			update: true,
			publish: true,
			fields: { readingTime: { read: true, update: true } },
		});
		expect(await (await send('GET', '/api/posts/access', undefined, editor)).json()).toMatchObject({
			create: true,
			update: false,
		});

		const author = await joinAs('au@example.com', 'author');
		expect(await (await send('GET', `/api/posts/${featured.id}/access`, undefined, author)).json()).toMatchObject({
			update: false,
			delete: false,
			fields: { readingTime: { read: false, update: false } },
		});
		const reader = (await (await send('POST', '/api/keys', { name: 'r', access: 'read' })).json()).key;
		expect(await (await send('GET', `/api/posts/${featured.id}/access`, undefined, reader)).json()).toMatchObject({
			update: false,
			delete: false,
			publish: false,
		});
		expect((await get('/api/posts/nope/access')).status).toBe(404);
		// a singleton: its entry once it exists
		expect(await (await get('/api/settings/access')).json()).toMatchObject({ create: true, update: false });
		await send('PATCH', '/api/settings', { siteName: 'Site' });
		expect(await (await get('/api/settings/access')).json()).toMatchObject({
			create: false,
			update: true,
			delete: false,
		});
	});

	describe('in releases', () => {
		let db: DatabaseSync;
		// an author named Slow waits in the publish rule while `hold` is set
		let hold: Promise<void> | undefined;
		let entered = () => {};
		const rules = defineConfig({
			...ruled,
			collections: ruled.collections.map((collection): Collection => {
				if (collection.slug !== 'authors') return collection;
				return {
					...collection,
					access: {
						publish: async ({ user, doc }) => {
							if (doc.name === 'Slow' && hold) {
								entered();
								await hold;
							}
							return doc.name !== 'Locked' || user?.role === 'admin';
						},
					},
					fields: collection.fields.map((f) =>
						f.name === 'bio' ? { ...f, validate: (value) => value !== 'bad' || 'Not this bio' } : f,
					),
				};
			}),
		});

		beforeEach(async () => {
			db = openDb(':memory:');
			app = await createApp({ config: rules, db });
			token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
			hold = undefined;
		});

		const draft = async (collection: string, body: object) =>
			(await (await send('POST', `/api/${collection}`, body)).json()).id as string;
		/** Changes a stored draft past validation, as a config change can. */
		const corrupt = (id: string, path: string, value: unknown) =>
			db
				.prepare(`UPDATE entries SET data = json_set(data, '${path}', json(?)) WHERE id = ?`)
				.run(JSON.stringify(value), id);
		const release = async (as = token) =>
			(await (await send('POST', '/api/releases', { name: 'R' }, as)).json()).id as string;
		const add = (r: string, collection: string, id: string, action = 'publish', as = token) =>
			send('POST', `/api/releases/${r}/items`, { collection, id, action }, as);

		it('refuses the whole release when an item fails the publish rule or validation', async () => {
			const editor = await joinAs('ed@example.com', 'editor');
			const post = await draft('posts', { title: 'P' });
			const ok = await draft('authors', { name: 'Ok' });
			const bad = await draft('authors', { name: 'Bad' });
			db.prepare("UPDATE entries SET data = '{}' WHERE id = ?").run(bad);
			const locked = (await create('authors', { name: 'Locked' })).id;
			const r = await release(editor);
			// only admins may publish posts, or unpublish Locked
			expect((await add(r, 'posts', post, 'publish', editor)).status).toBe(403);
			expect((await add(r, 'authors', locked, 'unpublish', editor)).status).toBe(403);
			expect((await add(r, 'posts', post)).status).toBe(201);
			expect((await add(r, 'authors', locked, 'unpublish')).status).toBe(201);
			for (const id of [ok, bad]) expect((await add(r, 'authors', id, 'publish', editor)).status).toBe(201);

			const refused = await send('POST', `/api/releases/${r}/publish`, undefined, editor);
			expect(refused.status).toBe(422);
			expect((await refused.json()).items).toEqual([
				expect.objectContaining({ collection: 'posts', entryId: post, error: 'forbidden' }),
				expect.objectContaining({ collection: 'authors', entryId: locked, action: 'unpublish', error: 'forbidden' }),
				expect.objectContaining({
					collection: 'authors',
					entryId: bad,
					error: 'invalid',
					issues: { name: expect.any(Array) },
				}),
			]);
			expect(await (await get(`/api/releases/${r}`)).json()).toMatchObject({ status: 'open' });
			expect((await get(`/api/posts/${post}`)).status).toBe(404);
			expect((await get(`/api/authors/${ok}`)).status).toBe(404);
			expect((await get(`/api/authors/${locked}`)).status).toBe(200);

			// without the invalid item, an admin publishes the rest
			expect((await send('DELETE', `/api/releases/${r}/items/authors/${bad}`)).status).toBe(204);
			expect(await (await send('POST', `/api/releases/${r}/publish`)).json()).toMatchObject({ status: 'published' });
			expect((await get(`/api/posts/${post}`)).status).toBe(200);
			expect((await get(`/api/authors/${ok}`)).status).toBe(200);
			expect((await get(`/api/authors/${locked}`)).status).toBe(404);
		});

		it('checks relations and custom validators, but not what is unpublished', async () => {
			const post = await draft('posts', { title: 'P' });
			corrupt(post, '$.author', 'nope');
			const custom = await draft('authors', { name: 'Custom' });
			corrupt(custom, '$.bio', 'bad');
			const live = (await create('authors', { name: 'Live' })).id;
			corrupt(live, '$.bio', 'bad');
			const r = await release();
			for (const [collection, id] of [
				['posts', post],
				['authors', custom],
			])
				expect((await add(r, collection, id)).status).toBe(201);
			expect((await add(r, 'authors', live, 'unpublish')).status).toBe(201);

			const refused = await send('POST', `/api/releases/${r}/publish`);
			expect(refused.status).toBe(422);
			expect((await refused.json()).items).toEqual([
				expect.objectContaining({ entryId: post, error: 'invalid', issues: { author: expect.any(Array) } }),
				expect.objectContaining({ entryId: custom, error: 'invalid', issues: { bio: ['Not this bio'] } }),
			]);
			expect((await get(`/api/authors/${live}`)).status).toBe(200);
		});

		it('checks the publish rule when a release is scheduled', async () => {
			const editor = await joinAs('ed@example.com', 'editor');
			const post = await draft('posts', { title: 'P' });
			const r = await release(editor);
			expect((await add(r, 'posts', post)).status).toBe(201);
			const at = new Date(Date.now() + 150).toISOString();
			const refused = await send('POST', `/api/releases/${r}/schedule`, { at }, editor);
			expect(refused.status).toBe(422);
			expect((await refused.json()).items).toEqual([expect.objectContaining({ entryId: post, error: 'forbidden' })]);
			expect(await (await get(`/api/releases/${r}`)).json()).toMatchObject({ scheduledAt: null });

			expect((await send('POST', `/api/releases/${r}/schedule`, { at })).status).toBe(200);
			await vi.waitFor(
				async () => expect(await (await get(`/api/releases/${r}`)).json()).toMatchObject({ status: 'published' }),
				{ timeout: 5000 },
			);
			expect((await send('GET', `/api/posts/${post}`, undefined, '')).status).toBe(200);
		});

		it('leaves out an item deleted while a rule runs', async () => {
			const slow = await draft('authors', { name: 'Slow' });
			const other = await draft('authors', { name: 'Other' });
			const r = await release();
			for (const id of [slow, other]) expect((await add(r, 'authors', id)).status).toBe(201);
			let go = () => {};
			hold = new Promise((resolve) => (go = resolve));
			const waiting = new Promise<void>((resolve) => (entered = resolve));
			const publishing = send('POST', `/api/releases/${r}/publish`);
			await waiting;
			expect((await send('DELETE', `/api/authors/${other}`)).status).toBe(204);
			go();
			const res = await publishing;
			expect(res.status).toBe(200);
			expect((await get(`/api/authors/${slow}`)).status).toBe(200);
		});
	});
});

describe('review workflow', () => {
	const password = 'long enough';
	const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
	const flow = defineConfig({
		...config,
		collections: config.collections.map(
			(collection): Collection =>
				collection.slug === 'posts'
					? {
							...collection,
							workflow: {
								stages: [
									{ name: 'draft' },
									{ name: 'review', label: 'In review' },
									{ name: 'approved', roles: ['editor'] },
								],
							},
						}
					: collection,
		),
	});
	let db: DatabaseSync;

	const joinAs = async (email: string, role: string) => {
		const { token: link } = await (await send('POST', '/api/users/invites', { email, role })).json();
		return (await (await send('POST', `/api/auth/invite/${link}`, { password }, '')).json()).token as string;
	};
	const move = (id: string, stage: string, as = token) => send('POST', `/api/posts/${id}/stage`, { stage }, as);

	beforeEach(async () => {
		db = openDb(':memory:');
		app = await createApp({ config: flow, db });
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
	});

	it('takes an entry through its stages before it is published', async () => {
		const author = await joinAs('au@example.com', 'author');
		const editor = await joinAs('ed@example.com', 'editor');
		const post = await (await send('POST', '/api/posts', { title: 'Hello' }, author)).json();
		expect(post.stage).toBe('draft');
		expect((await send('POST', `/api/posts/${post.id}/publish`)).status).toBe(409);
		expect(await (await send('POST', `/api/posts/${post.id}/publish`)).json()).toEqual({
			error: 'stage',
			stage: 'approved',
		});

		// the author may ask for review, but only an editor or an admin may approve
		expect(await (await move(post.id, 'review', author)).json()).toMatchObject({ stage: 'review' });
		expect((await move(post.id, 'approved', author)).status).toBe(403);
		expect((await move(post.id, 'nope')).status).toBe(400);
		expect((await move(post.id, 'approved', editor)).status).toBe(200);

		// saving keeps the stage; publishing sends the entry back to the start
		expect(await (await send('PATCH', `/api/posts/${post.id}`, { title: 'Hello!' })).json()).toMatchObject({
			stage: 'approved',
		});
		const published = await (await send('POST', `/api/posts/${post.id}/publish`)).json();
		expect(published).toMatchObject({ status: 'published', stage: 'draft' });
		expect(await (await get(`/api/posts/${post.id}`)).json()).not.toHaveProperty('stage');
		// unpublishing needs no stage
		expect((await send('POST', `/api/posts/${post.id}/unpublish`)).status).toBe(200);
	});

	it('refuses every other way of publishing before the stage', async () => {
		expect((await send('POST', '/api/posts?publish=1', { title: 'x' })).status).toBe(409);
		const post = await (await send('POST', '/api/posts', { title: 'x' })).json();
		expect((await send('PATCH', `/api/posts/${post.id}?publish=1`, { title: 'y' })).status).toBe(409);
		expect((await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(60_000) })).status).toBe(
			409,
		);
		expect(
			(await send('POST', `/api/posts/${post.id}/schedule`, { action: 'unpublish', at: soon(60_000) })).status,
		).toBe(201);
		const release = await (await send('POST', '/api/releases', { name: 'R' })).json();
		const add = await send('POST', `/api/releases/${release.id}/items`, {
			collection: 'posts',
			id: post.id,
			action: 'publish',
		});
		expect(add.status).toBe(409);
		// a collection without a workflow is as before
		expect((await send('POST', '/api/authors?publish=1', { name: 'Ana' })).status).toBe(201);
	});

	it('skips a scheduled publish of an entry that is no longer approved', async () => {
		const post = await (await send('POST', '/api/posts', { title: 'x' })).json();
		await move(post.id, 'approved');
		expect((await send('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: soon(150) })).status).toBe(
			201,
		);
		await move(post.id, 'review');
		// moving the entry back leaves the job in place; it is taken off the list when it has run, skipped or not
		expect(await (await get(`/api/posts/${post.id}/schedule`)).json()).toHaveLength(1);
		await vi.waitFor(async () => expect(await (await get(`/api/posts/${post.id}/schedule`)).json()).toEqual([]), {
			timeout: 5000,
		});
		expect((await get(`/api/posts/${post.id}`)).status).toBe(404);
	});

	it('checks the stages of a release', async () => {
		const ready = await (await send('POST', '/api/posts', { title: 'Ready' })).json();
		const later = await (await send('POST', '/api/posts', { title: 'Later' })).json();
		await move(ready.id, 'approved');
		await move(later.id, 'approved');
		const release = await (await send('POST', '/api/releases', { name: 'R' })).json();
		for (const post of [ready, later]) {
			const add = await send('POST', `/api/releases/${release.id}/items`, {
				collection: 'posts',
				id: post.id,
				action: 'publish',
			});
			expect(add.status).toBe(201);
		}
		await move(later.id, 'review');

		const now = await send('POST', `/api/releases/${release.id}/publish`);
		expect(now.status).toBe(409);
		expect(await now.json()).toMatchObject({ error: 'stage', items: [{ entryId: later.id }] });
		expect((await get(`/api/posts/${ready.id}`)).status).toBe(404);
		const open = await (await get(`/api/releases/${release.id}`)).json();
		expect(open.items.map((i: { entry: { ready: boolean } }) => i.entry.ready)).toEqual([true, false]);

		// at its time, a release publishes what is ready and marks the rest skipped
		await send('POST', `/api/releases/${release.id}/schedule`, { at: soon(150) });
		await vi.waitFor(
			async () => expect((await (await get(`/api/releases/${release.id}`)).json()).status).toBe('published'),
			{ timeout: 5000 },
		);
		const done = await (await get(`/api/releases/${release.id}`)).json();
		expect(done.status).toBe('published');
		expect(done.items.map((i: { skipped: boolean }) => i.skipped)).toEqual([false, true]);
		expect((await get(`/api/posts/${ready.id}`)).status).toBe(200);
		expect((await get(`/api/posts/${later.id}`)).status).toBe(404);
	});

	it('lists drafts by stage, and says where an entry may move', async () => {
		const a = await (await send('POST', '/api/posts', { title: 'a' })).json();
		const b = await (await send('POST', '/api/posts', { title: 'b' })).json();
		await move(b.id, 'review');
		const inReview = await (await get('/api/posts?draft=1&stage=review')).json();
		expect(inReview.docs.map((d: { id: string }) => d.id)).toEqual([b.id]);
		const atStart = await (await get('/api/posts?draft=1&stage=draft')).json();
		expect(atStart.docs.map((d: { id: string }) => d.id)).toEqual([a.id]);

		expect((await (await get(`/api/posts/${a.id}/access`)).json()).stages).toEqual(['review', 'approved']);
		const author = await joinAs('au@example.com', 'author');
		const own = await (await send('POST', '/api/posts', { title: 'mine' }, author)).json();
		expect((await (await send('GET', `/api/posts/${own.id}/access`, undefined, author)).json()).stages).toEqual([
			'review',
		]);
		expect((await (await send('GET', `/api/posts/${a.id}/access`, undefined, author)).json()).stages).toEqual([]);

		// a write key may move entries only into stages without roles
		const key = (await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json()).key;
		expect((await move(a.id, 'review', key)).status).toBe(200);
		expect((await move(a.id, 'approved', key)).status).toBe(403);
		expect((await send('POST', '/api/authors/x/stage', { stage: 'review' })).status).toBe(404);
	});

	it('puts entries from before at the first stage', async () => {
		db.prepare(
			"INSERT INTO entries (id, collection, data, created_at, updated_at) VALUES ('old', 'posts', '{\"title\":\"Old\"}', 'x', 'x')",
		).run();
		expect((await (await get('/api/posts/old?draft=1')).json()).stage).toBe('draft');
	});
});

describe('audit log', () => {
	type Row = {
		action: string;
		actor: { type: string; name: string | null };
		collection: string | null;
		entryId: string | null;
		details: Record<string, unknown> | null;
		ip: string | null;
		userAgent: string | null;
	};
	const log = async (query = '') => (await (await get(`/api/audit${query}`)).json()).docs as Row[];

	it('records changes to entries, with the fields that changed', async () => {
		const post = await (await send('POST', '/api/posts', { title: 'Hello' })).json();
		await send('PATCH', `/api/posts/${post.id}`, { title: 'Hello again', featured: true });
		await send('PATCH', `/api/posts/${post.id}?autosave=1`, { title: 'a' });
		await send('PATCH', `/api/posts/${post.id}?autosave=1`, { readingTime: 3 });
		await send('POST', `/api/posts/${post.id}/publish`);
		await send('DELETE', `/api/posts/${post.id}`);
		// reading isn't logged
		await get(`/api/posts?draft=1`);

		const rows = await log(`?entry=${post.id}`);
		expect(rows.map((r) => r.action)).toEqual([
			'entry.delete',
			'entry.publish',
			'entry.autosave',
			'entry.update',
			'entry.create',
		]);
		expect(rows.every((r) => r.actor.type === 'user' && r.actor.name === admin.email && r.collection === 'posts')).toBe(
			true,
		);
		expect(rows[3].details).toEqual({ fields: ['title', 'featured'] });
		// a run of autosaves is one row with every field it changed
		expect(rows[2].details).toEqual({ fields: ['title', 'readingTime'] });
		expect(rows[0].details).toEqual({ title: 'a' });
	});

	it('records logins, failed ones too, and who did what to users and keys', async () => {
		await send('POST', '/api/auth/login', { email: admin.email, password: 'wrong password' }, '');
		const ok = await (await send('POST', '/api/auth/login', admin, '')).json();
		await send('POST', '/api/auth/logout', undefined, ok.token);
		const key = await (await send('POST', '/api/keys', { name: 'Site', access: 'read' })).json();
		await send('DELETE', `/api/keys/${key.id}`);
		const invite = await (await send('POST', '/api/users/invites', { email: 'ed@example.com', role: 'editor' })).json();
		await send('POST', `/api/auth/invite/${invite.token}`, { password: 'long enough' }, '');

		const rows = await log();
		expect(rows.map((r) => [r.action, r.actor.name])).toEqual([
			['user.join', 'ed@example.com'],
			['user.invite', admin.email],
			['key.revoke', admin.email],
			['key.create', admin.email],
			['auth.logout', admin.email],
			['auth.login', admin.email],
			['auth.login_failed', admin.email],
			['auth.setup', admin.email],
		]);
		expect(rows.find((r) => r.action === 'key.revoke')!.details).toEqual({ name: 'Site' });
		expect(rows.find((r) => r.action === 'user.invite')!.details).toEqual({ email: 'ed@example.com', role: 'editor' });
		// a key's own token never shows
		expect(JSON.stringify(rows)).not.toContain(key.key);

		expect((await log('?action=auth')).map((r) => r.action)).toEqual([
			'auth.logout',
			'auth.login',
			'auth.login_failed',
			'auth.setup',
		]);
		expect((await log('?action=auth.login')).length).toBe(1);
		expect((await log('?actor=ed@example.com')).length).toBe(1);
	});

	it('is for admins only', async () => {
		const { token: link } = await (
			await send('POST', '/api/users/invites', { email: 'ed@example.com', role: 'editor' })
		).json();
		const editor = (await (await send('POST', `/api/auth/invite/${link}`, { password: 'long enough' }, '')).json())
			.token;
		expect((await send('GET', '/api/audit', undefined, editor)).status).toBe(403);
		const key = (await (await send('POST', '/api/keys', { name: 'k', access: 'write' })).json()).key;
		expect((await send('GET', '/api/audit', undefined, key)).status).toBe(403);
		expect((await send('GET', '/api/audit', undefined, '')).status).toBe(401);
	});

	it('trusts X-Forwarded-For only with trustProxy (or from the admin in-process), using rightmost hops', async () => {
		const login = (forwarded = '203.0.113.7', env?: object) =>
			app.request(
				'/api/auth/login',
				{
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						...(forwarded ? { 'x-forwarded-for': forwarded } : {}),
						'user-agent': 'Browser/1.0',
					},
					body: JSON.stringify(admin),
				},
				env,
			);
		const socket = (remoteAddress: string) => ({
			incoming: { socket: { remoteAddress, remotePort: 1, remoteFamily: 'IPv4' } },
		});
		// Without trustProxy, spoofed X-Forwarded-For is ignored even from loopback (127.0.0.1 / ::1)
		await login('203.0.113.7', socket('198.51.100.1'));
		await login('203.0.113.7', socket('127.0.0.1'));
		await login('203.0.113.7', socket('::1'));
		await login('203.0.113.7', { braceAdmin: true });
		const [fromAdmin, ipv6Loop, ipv4Loop, remote] = await log('?action=auth.login');
		expect(remote).toMatchObject({ ip: '198.51.100.1', userAgent: 'Browser/1.0' });
		expect(ipv4Loop.ip).toBe('127.0.0.1');
		expect(ipv6Loop.ip).toBe('::1');
		expect(fromAdmin.ip).toBe('203.0.113.7');

		// trustProxy: true trusts 1 proxy hop (rightmost non-empty entry)
		app = await createApp({ config: defineConfig({ ...config, trustProxy: true }), db: openDb(':memory:') });
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		await login('198.51.100.99, 203.0.113.7, , ', socket('198.51.100.1'));
		await login(' , ', socket('198.51.100.1'));
		const [emptyHeader, rightmost] = await log('?action=auth.login');
		expect(rightmost.ip).toBe('203.0.113.7');
		expect(emptyHeader.ip).toBe('198.51.100.1');

		// trustProxy: 2 selects the 2nd hop from the right, clamping to index 0 when fewer hops exist
		app = await createApp({ config: defineConfig({ ...config, trustProxy: 2 }), db: openDb(':memory:') });
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		await login('198.51.100.99, 203.0.113.8, 10.0.0.1', socket('198.51.100.1'));
		await login('203.0.113.5', socket('198.51.100.1'));
		const [clamped, twoHops] = await log('?action=auth.login');
		expect(twoHops.ip).toBe('203.0.113.8');
		expect(clamped.ip).toBe('203.0.113.5');
	});

	it('records scheduled publishing as the server, and forgets old rows', async () => {
		const db = openDb(':memory:');
		app = await createApp({ config: defineConfig({ ...config, audit: { days: 30 } }), db });
		db.prepare(
			"INSERT INTO audit_log (at, actor_type, action) VALUES ('2020-01-01T00:00:00.000Z', 'system', 'old.thing')",
		).run();
		token = (await (await send('POST', '/api/auth/setup', admin)).json()).token;
		const post = await (await send('POST', '/api/posts', { title: 'Later' })).json();
		await send('POST', `/api/posts/${post.id}/schedule`, {
			action: 'publish',
			at: new Date(Date.now() + 150).toISOString(),
		});
		await vi.waitFor(async () => expect((await log())[0]).toMatchObject({ action: 'entry.publish' }), {
			timeout: 5000,
		});
		const rows = await log();
		expect(rows[0]).toMatchObject({
			action: 'entry.publish',
			actor: { type: 'system', name: `Scheduled by ${admin.email}` },
		});
		expect(rows.some((r) => r.action === 'old.thing')).toBe(false);
	});
});

describe('query plans', () => {
	/** Runs a request and returns SQLite's plan for each query it made on the entries table. */
	const plansOf = async (run: () => unknown, cfg = config) => {
		const db = openDb(':memory:');
		const queries: { sql: string; args: unknown[] }[] = [];
		const prepare = db.prepare.bind(db);
		db.prepare = (sql: string) => {
			const statement = prepare(sql);
			for (const method of ['get', 'all'] as const) {
				const original = statement[method].bind(statement);
				(statement[method] as unknown) = (...args: unknown[]) => {
					if (/FROM entries\b/.test(sql)) queries.push({ sql, args });
					return (original as (...a: unknown[]) => unknown)(...args);
				};
			}
			return statement;
		};
		app = await createApp({ config: cfg, db });
		token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
		await create('posts', { title: 'Hello' });
		queries.length = 0;
		await run();
		return queries.map(({ sql, args }) => ({
			sql,
			plan: (prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])) as { detail: string }[])
				.map((row) => row.detail)
				.join('; '),
		}));
	};

	it('lists published entries through an index', async () => {
		const plans = await plansOf(() => get('/api/posts'));
		expect(plans).toHaveLength(2);
		for (const { plan } of plans) expect(plan).toContain('USING INDEX entries_published');
	});

	it('filters published entries through the published index, and draft slugs through theirs', async () => {
		const plans = await plansOf(() => get('/api/posts?where[category][eq]=news&where[readingTime][gte]=1'));
		expect(plans).toHaveLength(2);
		for (const { plan } of plans) expect(plan).toContain('USING INDEX entries_published');
		const [count] = await plansOf(() => get('/api/posts?draft=1&where[slug][eq]=hello'));
		expect(count.plan).toContain('uniq_posts_slug');
	});

	it('searches through the full-text index', async () => {
		const plans = await plansOf(() => get('/api/posts?search=hello'));
		expect(plans).toHaveLength(2);
		for (const { plan } of plans) {
			expect(plan).toContain('VIRTUAL TABLE INDEX');
			expect(plan).toContain('SEARCH entries USING INTEGER PRIMARY KEY');
		}
	});

	it('checks for a taken slug in each locale through its unique index', async () => {
		const cfg = defineConfig({
			localization: { locales: ['en', 'bg', 'ar'] },
			collections: [
				{
					slug: 'posts',
					useAsTitle: 'title',
					fields: [
						{ name: 'title', type: 'text', required: true, localized: true },
						{ name: 'slug', type: 'slug', localized: true },
					],
				},
			],
		});
		const plans = await plansOf(
			() => send('POST', '/api/posts?locale=all', { title: { en: 'Other', bg: 'Здравей', ar: 'مرحبا' } }),
			cfg,
		);
		const checks = plans.filter(({ sql }) => sql.startsWith('SELECT 1 FROM entries'));
		// when the request is checked, and again in the transaction that writes it
		expect(checks.map(({ plan }) => plan.match(/uniq_posts_slug\.\w+/)?.[0])).toEqual([
			'uniq_posts_slug.en',
			'uniq_posts_slug.bg',
			'uniq_posts_slug.ar',
			'uniq_posts_slug.en',
			'uniq_posts_slug.bg',
			'uniq_posts_slug.ar',
		]);
	});

	it('checks for a taken slug through the unique index', async () => {
		const plans = await plansOf(() => create('posts', { title: 'Hello' }));
		const check = plans.find(({ sql }) => sql.startsWith('SELECT 1 FROM entries'));
		expect(check?.plan).toContain(`USING INDEX uniq_posts_slug`);
	});
});

describe('localisation', () => {
	const localized = defineConfig({
		localization: { locales: ['en', 'bg', 'ar'] },
		collections: [
			{
				slug: 'posts',
				useAsTitle: 'title',
				preview: (doc) => `https://example.com/${doc.slug}`,
				fields: [
					{ name: 'title', type: 'text', required: true, localized: true },
					{ name: 'slug', type: 'slug', localized: true },
					{ name: 'views', type: 'number' },
				],
			},
			{ slug: 'notes', fields: [{ name: 'post', type: 'relation', to: 'posts' }] },
		],
	});
	const start = async (cfg = localized, db = openDb(':memory:'), webhookFetch?: typeof fetch) => {
		app = await createApp({ config: cfg, db, webhookFetch });
		token = undefined;
		token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
		return db;
	};
	const post = async (title: unknown, query = '') => {
		const res = await send('POST', `/api/posts?publish=1${query}`, { title });
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string };
	};
	const read = async (id: string, query = '') => (await get(`/api/posts/${id}?${query}`)).json();

	beforeEach(async () => {
		await start();
	});

	it('lists the locales and their direction', async () => {
		expect(await (await get('/api/locales')).json()).toEqual({
			defaultLocale: 'en',
			locales: [
				{ code: 'en', dir: 'ltr' },
				{ code: 'bg', dir: 'ltr' },
				{ code: 'ar', dir: 'rtl' },
			],
		});
	});

	it('stores a value per locale and reads one locale at a time', async () => {
		const { id } = await post('Hello');
		// no locale: the default locale, as a plain value
		expect(await read(id)).toMatchObject({ title: 'Hello', slug: 'hello' });
		// writing one locale keeps the others
		const patched = await send('PATCH', `/api/posts/${id}?locale=bg`, { title: 'Здравей' });
		expect(await patched.json()).toMatchObject({ title: 'Здравей', slug: 'zdravey' });
		await send('POST', `/api/posts/${id}/publish`);
		expect(await read(id, 'locale=bg')).toMatchObject({ title: 'Здравей' });
		expect(await read(id)).toMatchObject({ title: 'Hello' });
		// arabic has no value, so it falls back to the default locale, or to nothing
		expect(await read(id, 'locale=ar')).toMatchObject({ title: 'Hello' });
		expect(await read(id, 'locale=ar&fallback=bg')).toMatchObject({ title: 'Здравей' });
		expect(await read(id, 'locale=ar&fallback=none')).toMatchObject({ title: null });
		// all: the stored maps
		expect(await read(id, 'locale=all&draft=1')).toMatchObject({
			title: { en: 'Hello', bg: 'Здравей' },
			slug: { en: 'hello', bg: 'zdravey' },
		});
	});

	it('refuses an unknown locale', async () => {
		const res = await get('/api/posts?locale=fr');
		expect(res.status).toBe(400);
		expect((await res.json()).issues.locale[0]).toContain('Must be one of');
		expect((await get('/api/posts?fallback=fr')).status).toBe(400);
	});

	it('adds a code for each issue and keeps the messages as they were', async () => {
		const res = await send('POST', '/api/posts', { title: 'Hi', nope: 1 });
		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.error).toBe('invalid');
		expect(body.issues).toEqual({ nope: ['Unknown field'] });
		expect(body.details).toEqual({ nope: [{ code: 'unknown_field' }] });
		const missing = await (await send('POST', '/api/posts?locale=bg', { title: 'Здравей' })).json();
		expect(missing.issues).toEqual({ 'title.en': ['Required'] });
		expect(missing.details).toEqual({ 'title.en': [{ code: 'required' }] });
		// an answer with no coded message has no details
		expect((await (await get('/api/posts?locale=fr')).json()).details).toBeUndefined();
	});

	it('merges maps with locale=all, and a null clears a locale', async () => {
		const { id } = await post('Hello');
		await send('PATCH', `/api/posts/${id}?locale=all`, { title: { bg: 'Здравей', ar: 'مرحبا' } });
		expect(await read(id, 'locale=all&draft=1')).toMatchObject({ title: { en: 'Hello', bg: 'Здравей', ar: 'مرحبا' } });
		await send('PATCH', `/api/posts/${id}?locale=all`, { title: { ar: null } });
		expect((await read(id, 'locale=all&draft=1')).title).toEqual({ en: 'Hello', bg: 'Здравей' });
		// an unknown locale in the body is refused
		const bad = await send('PATCH', `/api/posts/${id}?locale=all`, { title: { fr: 'Salut' } });
		expect((await bad.json()).issues).toEqual({ 'title.fr': ['Unknown field'] });
	});

	it('requires a value in the default locale only', async () => {
		const res = await send('POST', '/api/posts?locale=bg', { title: 'Здравей' });
		expect(res.status).toBe(400);
		expect((await res.json()).issues).toEqual({ 'title.en': ['Required'] });
		const { id } = await post('Hello');
		// the other locales may stay empty, and the default can't be cleared
		expect((await send('PATCH', `/api/posts/${id}?locale=bg`, { title: null })).status).toBe(200);
		expect((await send('PATCH', `/api/posts/${id}`, { title: null })).status).toBe(400);
	});

	it('keeps slugs unique within a locale, not across locales', async () => {
		const first = await post('Hello');
		await send('PATCH', `/api/posts/${first.id}?locale=bg`, { title: 'Hello' });
		expect(await read(first.id, 'locale=all&draft=1')).toMatchObject({ slug: { en: 'hello', bg: 'hello' } });
		// a taken slug in one locale is a clash in that locale
		const clash = await send('POST', '/api/posts?locale=all', { title: { en: 'Other' }, slug: { en: 'hello' } });
		expect(clash.status).toBe(400);
		expect((await clash.json()).issues).toEqual({ 'slug.en': ['Another entry already has this value'] });
		// and one made from the title gets a number
		const second = await post('Hello');
		expect((await read(second.id)).slug).toBe('hello-2');
	});

	it('puts relations in the locale asked for', async () => {
		const { id } = await post('Hello');
		await send('PATCH', `/api/posts/${id}?locale=bg&publish=1`, { title: 'Здравей' });
		const note = await (await send('POST', '/api/notes?publish=1', { post: id })).json();
		const filled = await (await get(`/api/notes/${note.id}?depth=1&locale=bg`)).json();
		expect(filled.post.title).toBe('Здравей');
		expect((await (await get(`/api/notes/${note.id}?depth=1`)).json()).post.title).toBe('Hello');
	});

	it('searches and sorts in the locale asked for', async () => {
		await post('Apple');
		const b = await post('Banana');
		await send('PATCH', `/api/posts/${b.id}?locale=bg&publish=1`, { title: 'Ябълка' });
		const titles = async (query: string) =>
			((await (await get(`/api/posts?${query}`)).json()).docs as { title: string }[]).map((d) => d.title);
		expect(await titles('q=Ябълка&locale=bg')).toEqual(['Ябълка']);
		expect(await titles('q=Ябълка')).toEqual([]);
		// in Bulgarian, the post with no translation sorts by its English title
		expect(await titles('sort=title&locale=bg')).toEqual(['Apple', 'Ябълка']);
		expect(await titles('sort=-title')).toEqual(['Banana', 'Apple']);
	});

	it('shows which translations are missing or out of date', async () => {
		const { id } = await post('Hello');
		type Status = Record<string, { status: string; fields: Record<string, string> }>;
		const status = async () => (await (await get(`/api/posts/${id}/translations`)).json()) as Status;
		expect(await status()).toEqual({
			bg: { status: 'missing', fields: { title: 'missing', slug: 'missing' } },
			ar: { status: 'missing', fields: { title: 'missing', slug: 'missing' } },
		});
		const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
		await wait();
		await send('PATCH', `/api/posts/${id}?locale=bg`, { title: 'Здравей' });
		expect((await status()).bg).toEqual({ status: 'ok', fields: { title: 'ok', slug: 'ok' } });
		await wait();
		// changing the English title makes the Bulgarian one out of date; the slug is kept as it was
		await send('PATCH', `/api/posts/${id}`, { title: 'Hello again' });
		expect((await status()).bg).toEqual({ status: 'outdated', fields: { title: 'outdated', slug: 'ok' } });
		await wait();
		await send('PATCH', `/api/posts/${id}?locale=bg`, { title: 'Здравей отново' });
		expect((await status()).bg.status).toBe('ok');
	});

	it('logs the locale of a changed field', async () => {
		const { id } = await post('Hello');
		await send('PATCH', `/api/posts/${id}?locale=bg`, { title: 'Здравей' });
		const rows = (await (await get('/api/audit?action=entry.update')).json()).docs as {
			details: { fields: string[] };
		}[];
		expect(rows[0].details.fields).toEqual(['title.bg', 'slug.bg']);
	});

	it('makes the preview link for the locale being edited', async () => {
		const { id } = await post('Hello');
		await send('PATCH', `/api/posts/${id}?locale=bg`, { title: 'Здравей' });
		const link = async (query: string) =>
			((await (await send('POST', `/api/posts/${id}/preview?${query}`)).json()) as { url: string }).url;
		expect(await link('locale=bg')).toContain('https://example.com/zdravey');
		expect(await link('locale=en')).toContain('https://example.com/hello');
	});

	it('sends every locale to webhooks', async () => {
		const sent: string[] = [];
		await start(localized, openDb(':memory:'), async (_url, init) => {
			sent.push(String(init?.body));
			return new Response('ok');
		});
		await send('POST', '/api/webhooks', { name: 'Site', url: 'https://example.com/hook', events: ['entry.publish'] });
		await post('Hello');
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		expect(JSON.parse(sent[0]).entry.title).toEqual({ en: 'Hello' });
	});
});

describe('localised content in a database', () => {
	const plain = defineConfig({
		collections: [{ slug: 'posts', useAsTitle: 'title', fields: [{ name: 'title', type: 'text', required: true }] }],
	});
	const withLocales = defineConfig({
		localization: { locales: ['en', 'bg'] },
		collections: [
			{
				slug: 'posts',
				useAsTitle: 'title',
				fields: [{ name: 'title', type: 'text', required: true, localized: true }],
			},
		],
	});

	it('wraps the values of a field that becomes localized, and unwraps them again', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const path = join(dir, 'cms.db');
		const handles: DatabaseSync[] = [];
		const open = () => {
			const db = openDb(path);
			handles.push(db);
			return db;
		};
		try {
			const before = open();
			app = await createApp({ config: plain, db: before });
			token = undefined;
			token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
			const post = await create('posts', { title: 'Hello' });
			before.close();

			const db = open();
			app = await createApp({ config: withLocales, db });
			const data = (table: string, column: string) =>
				(db.prepare(`SELECT ${column} AS json FROM ${table}`).all() as { json: string }[]).map((r) =>
					JSON.parse(r.json),
				);
			expect(data('entries', 'data')).toEqual([{ title: { en: 'Hello' } }]);
			expect(data('entries', 'published')).toEqual([{ title: { en: 'Hello' } }]);
			expect(data('versions', 'data')).toEqual([{ title: { en: 'Hello' } }, { title: { en: 'Hello' } }]);
			expect(await (await get(`/api/posts/${post.id}`)).json()).toMatchObject({ title: 'Hello' });

			// a translation stops the field from becoming plain again
			await send('PATCH', `/api/posts/${post.id}?locale=bg`, { title: 'Здравей' });
			db.close();
			const again = open();
			await expect(() => createApp({ config: plain, db: again })).rejects.toThrow('no longer localized');
			again.close();

			// without it, the default locale's value comes back
			const last = open();
			app = await createApp({ config: withLocales, db: last });
			await send('PATCH', `/api/posts/${post.id}?locale=bg`, { title: null });
			last.close();
			const plainAgain = open();
			app = await createApp({ config: plain, db: plainAgain });
			expect(await (await get(`/api/posts/${post.id}?draft=1`)).json()).toMatchObject({ title: 'Hello' });
			const stored = plainAgain.prepare('SELECT data FROM entries').all() as { data: string }[];
			expect(stored.map((r) => JSON.parse(r.data))).toEqual([{ title: 'Hello' }]);
			plainAgain.close();
		} finally {
			for (const db of handles) if (db.isOpen) db.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('sites', () => {
	const multi = defineConfig({
		localization: { locales: ['en', 'bg'] },
		sites: [
			{ name: 'main', label: 'Main', domains: ['main.example.com'] },
			{ name: 'shop', domains: ['shop.example.com'], locales: ['en'] },
		],
		roles: { shopper: { collections: { posts: ['read', 'create', 'update'] }, sites: ['shop'] } },
		collections: [
			{
				slug: 'posts',
				useAsTitle: 'title',
				fields: [
					{ name: 'title', type: 'text', required: true, localized: true },
					{ name: 'slug', type: 'slug', from: 'title', localized: true },
					{ name: 'author', type: 'relation', to: 'authors' },
					{ name: 'cover', type: 'upload' },
				],
			},
			{ slug: 'authors', shared: true, useAsTitle: 'name', fields: [{ name: 'name', type: 'text' }] },
			{ slug: 'settings', single: true, fields: [{ name: 'tagline', type: 'text' }] },
			{ slug: 'rules', single: true, shared: true, fields: [{ name: 'text', type: 'text' }] },
		],
	});
	const start = async (cfg = multi, db = openDb(':memory:'), extra: object = {}) => {
		app = await createApp({ config: cfg, db, ...extra });
		token = undefined;
		token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
		return db;
	};
	const post = async (site: string, title: string, extra: object = {}) => {
		const res = await send('POST', `/api/posts?site=${site}&publish=1`, { title, ...extra });
		expect(res.status).toBe(201);
		return (await res.json()) as { id: string };
	};
	const titles = async (path: string) =>
		((await (await get(path)).json()).docs as { title: string }[]).map((d) => d.title);

	beforeEach(async () => {
		await start();
	});

	it('lists the sites', async () => {
		expect(await (await send('GET', '/api/sites', undefined, '')).json()).toEqual([
			{ name: 'main', label: 'Main', locales: ['en', 'bg'], domains: ['main.example.com'] },
			{ name: 'shop', label: null, locales: ['en'], domains: ['shop.example.com'] },
		]);
		expect((await (await get('/api/auth/me')).json()).sites.map((s: { name: string }) => s.name)).toEqual([
			'main',
			'shop',
		]);
	});

	it('keeps entries apart, with the same slug in each site', async () => {
		const a = await post('main', 'Hello');
		const b = await post('shop', 'Hello');
		expect(await (await get(`/api/posts/${a.id}?site=main`)).json()).toMatchObject({ slug: 'hello' });
		expect(await (await get(`/api/posts/${b.id}?site=shop`)).json()).toMatchObject({ slug: 'hello' });
		expect(await titles('/api/posts?site=main')).toEqual(['Hello']);
		expect(await titles('/api/posts?site=shop')).toEqual(['Hello']);
		// the same slug twice in one site still gets a number
		const again = await post('main', 'Hello');
		expect(await (await get(`/api/posts/${again.id}?site=main`)).json()).toMatchObject({ slug: 'hello-2' });
		// an entry doesn't exist in the other site
		expect((await get(`/api/posts/${a.id}?site=shop`)).status).toBe(404);
		expect((await send('PATCH', `/api/posts/${a.id}?site=shop`, { title: 'x' })).status).toBe(404);
		expect((await send('DELETE', `/api/posts/${a.id}?site=shop`)).status).toBe(404);
		expect((await send('POST', `/api/posts/${a.id}/publish?site=shop`)).status).toBe(404);
	});

	it('picks the site from ?site=, then the host, then the first site', async () => {
		await post('shop', 'In the shop');
		await post('main', 'On main');
		const viaHost = async (host: string, path = '/api/posts') =>
			(
				(await (await app.request(path, { headers: { host, authorization: `Bearer ${token}` } })).json()).docs as {
					title: string;
				}[]
			).map((d) => d.title);
		expect(await viaHost('shop.example.com')).toEqual(['In the shop']);
		expect(await viaHost('Shop.Example.com:8080')).toEqual(['In the shop']);
		expect(await viaHost('other.example.com')).toEqual(['On main']);
		expect(await titles('/api/posts')).toEqual(['On main']);
		// ?site= wins over the host
		expect(await viaHost('shop.example.com', '/api/posts?site=main')).toEqual(['On main']);
		// X-Forwarded-Host counts only when the proxy is trusted
		const forwarded = async () => {
			const res = await app.request('/api/posts', {
				headers: { 'x-forwarded-host': 'shop.example.com', authorization: `Bearer ${token}` },
			});
			return ((await res.json()).docs as { title: string }[]).map((d) => d.title);
		};
		expect(await forwarded()).toEqual(['On main']);
		const db = openDb(':memory:');
		app = await createApp({ config: { ...multi, trustProxy: true }, db });
		token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
		await post('shop', 'In the shop');
		expect(await forwarded()).toEqual(['In the shop']);
		// Rightmost hop is picked from comma-separated X-Forwarded-Host
		const multiHopRes = await app.request('/api/posts', {
			headers: { 'x-forwarded-host': 'other.example.com, shop.example.com', authorization: `Bearer ${token}` },
		});
		expect(((await multiHopRes.json()).docs as { title: string }[]).map((d) => d.title)).toEqual(['In the shop']);
	});

	it('refuses an unknown site', async () => {
		const res = await get('/api/posts?site=nope');
		expect(res.status).toBe(400);
		expect((await res.json()).issues.site[0]).toContain('main, shop');
	});

	it('has one singleton per site, with the site in its id, and shared ones with the slug', async () => {
		await send('PATCH', '/api/settings?site=main', { tagline: 'Main' });
		await send('PATCH', '/api/settings?site=shop', { tagline: 'Shop' });
		expect(await (await get('/api/settings?site=main&draft=1')).json()).toMatchObject({
			id: 'settings:main',
			tagline: 'Main',
		});
		expect(await (await get('/api/settings?site=shop&draft=1')).json()).toMatchObject({
			id: 'settings:shop',
			tagline: 'Shop',
		});
		expect((await send('POST', '/api/settings/publish?site=shop')).status).toBe(200);
		expect(await (await get('/api/settings?site=shop')).json()).toMatchObject({ tagline: 'Shop' });
		await send('PATCH', '/api/rules?site=main', { text: 'One' });
		expect(await (await get('/api/rules?site=shop&draft=1')).json()).toMatchObject({ id: 'rules', text: 'One' });
	});

	it('shares the entries of a shared collection', async () => {
		const author = await create('authors', { name: 'Ana' });
		expect(((await (await get('/api/authors?site=shop')).json()).docs as unknown[]).length).toBe(1);
		const a = await post('main', 'With author', { author: author.id });
		expect(await (await get(`/api/posts/${a.id}?site=main&depth=1`)).json()).toMatchObject({ author: { name: 'Ana' } });
	});

	it("refuses a relation to another site's entry in a per-site collection", async () => {
		const cfg = defineConfig({
			sites: [{ name: 'a' }, { name: 'b' }],
			collections: [
				{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] },
				{ slug: 'links', fields: [{ name: 'page', type: 'relation', to: 'pages' }] },
			],
		});
		await start(cfg);
		const page = (await (await send('POST', '/api/pages?site=a', { title: 'x' })).json()) as { id: string };
		expect((await send('POST', '/api/links?site=a', { page: page.id })).status).toBe(201);
		const res = await send('POST', '/api/links?site=b', { page: page.id });
		expect(res.status).toBe(400);
		expect((await res.json()).issues.page[0]).toContain('No pages entry');
	});

	it('limits a role to its sites', async () => {
		const invite = await (
			await send('POST', '/api/users/invites', { email: 'sam@example.com', role: 'shopper' })
		).json();
		const joined = await send('POST', `/api/auth/invite/${invite.token}`, { password: 'long enough' }, '');
		const sam = (await joined.json()).token as string;
		const me = await (await send('GET', '/api/auth/me', undefined, sam)).json();
		expect(me.sites.map((s: { name: string }) => s.name)).toEqual(['shop']);
		expect(me.permissions.releases).toBe(false);
		expect((await send('GET', '/api/posts?site=shop', undefined, sam)).status).toBe(200);
		expect((await send('POST', '/api/posts?site=shop', { title: 'Mine' }, sam)).status).toBe(201);
		expect((await send('GET', '/api/posts?site=main', undefined, sam)).status).toBe(403);
		expect((await send('POST', '/api/posts?site=main', { title: 'No' }, sam)).status).toBe(403);
	});

	it('limits the languages to those of the site', async () => {
		expect((await (await get('/api/locales?site=shop')).json()).locales.map((l: { code: string }) => l.code)).toEqual([
			'en',
		]);
		expect((await get('/api/posts?site=shop&locale=bg')).status).toBe(400);
		expect((await get('/api/posts?site=main&locale=bg')).status).toBe(200);
	});

	it('keeps unique fields unique per site', async () => {
		const cfg = defineConfig({
			sites: [{ name: 'a' }, { name: 'b' }],
			collections: [{ slug: 'tags', fields: [{ name: 'code', type: 'text', unique: true }] }],
		});
		await start(cfg);
		expect((await send('POST', '/api/tags?site=a', { code: 'x' })).status).toBe(201);
		expect((await send('POST', '/api/tags?site=b', { code: 'x' })).status).toBe(201);
		expect((await send('POST', '/api/tags?site=a', { code: 'x' })).status).toBe(400);
	});

	it('adds the site to webhooks', async () => {
		const calls: { body: string }[] = [];
		const webhookFetch = (async (_url: unknown, init: { body: string }) => {
			calls.push(init);
			return new Response('ok');
		}) as unknown as typeof fetch;
		await start(multi, openDb(':memory:'), { webhookFetch });
		await send('POST', '/api/webhooks', {
			name: 'Hook',
			url: 'https://hooks.example.com/x',
			events: ['entry.publish'],
		});
		await post('shop', 'Hooked');
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		expect(JSON.parse(calls[0].body)).toMatchObject({ event: 'entry.publish', site: 'shop', collection: 'posts' });
	});

	it('shows the files of the site and the shared ones', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		try {
			await start(multi, openDb(':memory:'), { uploadsDir: dir });
			const up = async (site: string, name: string, shared = false) => {
				const form = new FormData();
				form.set('file', new File([new Uint8Array([1, 2, 3])], name));
				if (shared) form.set('shared', '1');
				const res = await app.request(`/api/media?site=${site}`, {
					method: 'POST',
					body: form,
					headers: { authorization: `Bearer ${token}` },
				});
				expect(res.status).toBe(201);
				return (await res.json()) as { id: string; site: string | null };
			};
			const mainFile = await up('main', 'a.bin');
			const shopFile = await up('shop', 'b.bin');
			const shared = await up('shop', 'c.bin', true);
			expect([mainFile.site, shopFile.site, shared.site]).toEqual(['main', 'shop', null]);
			const names = async (site: string) =>
				((await (await get(`/api/media?site=${site}`)).json()).docs as { filename: string }[])
					.map((m) => m.filename)
					.sort();
			expect(await names('main')).toEqual(['a.bin', 'c.bin']);
			expect(await names('shop')).toEqual(['b.bin', 'c.bin']);
			expect((await get(`/api/media/${mainFile.id}?site=shop`)).status).toBe(404);
			expect((await get(`/api/media/${shared.id}?site=main`)).status).toBe(200);
			// a post can't use the other site's file
			expect((await send('POST', '/api/posts?site=shop', { title: 'x', cover: mainFile.id })).status).toBe(400);
			expect((await send('POST', '/api/posts?site=shop', { title: 'x', cover: shared.id })).status).toBe(201);
			// sharing a file of the site
			const res = await send('PATCH', `/api/media/${shopFile.id}?site=shop`, { shared: true });
			expect((await res.json()).site).toBeNull();
			expect(await names('main')).toEqual(['a.bin', 'b.bin', 'c.bin']);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('uses an index for the published list of a site', async () => {
		const db = await start();
		const sql =
			'SELECT id FROM entries WHERE collection = ? AND site IS ? AND published IS NOT NULL ORDER BY published_at DESC, id LIMIT 10';
		const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('posts', 'main') as { detail: string }[])
			.map((r) => r.detail)
			.join(' ');
		expect(plan).toContain('USING INDEX entries_published_by_site');
	});
});

describe('sites in a database', () => {
	const plain = defineConfig({
		collections: [
			{ slug: 'posts', useAsTitle: 'title', fields: [{ name: 'title', type: 'text', required: true }] },
			{ slug: 'settings', single: true, fields: [{ name: 'tagline', type: 'text' }] },
		],
	});
	const two = defineConfig({ ...plain, sites: [{ name: 'main' }, { name: 'shop' }] });
	const one = defineConfig({ ...plain, sites: [{ name: 'main' }] });

	const inFile = async (run: (open: () => DatabaseSync) => Promise<void>) => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const handles: DatabaseSync[] = [];
		const open = () => {
			const db = openDb(join(dir, 'cms.db'));
			handles.push(db);
			return db;
		};
		try {
			await run(open);
		} finally {
			for (const db of handles) if (db.isOpen) db.close();
			rmSync(dir, { recursive: true, force: true });
		}
	};

	it('moves existing entries to the first site, renames a singleton, and refuses to drop a site that is used', async () => {
		await inFile(async (open) => {
			const before = open();
			app = await createApp({ config: plain, db: before });
			token = undefined;
			token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
			await create('posts', { title: 'Hello' });
			await send('PATCH', '/api/settings', { tagline: 'Hi' });
			await send('POST', '/api/settings/publish');
			expect((await send('POST', '/api/settings/settings/comments', { body: 'check the tagline' })).status).toBe(201);
			before.close();

			const db = open();
			app = await createApp({ config: two, db });
			expect(await (await get('/api/posts?site=main')).json()).toMatchObject({ total: 1 });
			expect(await (await get('/api/posts?site=shop')).json()).toMatchObject({ total: 0 });
			expect(await (await get('/api/settings?site=main')).json()).toMatchObject({ id: 'settings:main', tagline: 'Hi' });
			expect(db.prepare(`SELECT count(*) AS n FROM versions WHERE entry_id = 'settings:main'`).get()).toMatchObject({
				n: 2,
			});
			expect(db.prepare('SELECT entry_id FROM comments').get()).toEqual({ entry_id: 'settings:main' });
			await send('POST', '/api/posts?site=shop', { title: 'Other' });
			db.close();

			// the shop's entry blocks removing it
			const again = open();
			await expect(() => createApp({ config: one, db: again })).rejects.toThrow('site "shop" is not in the config');
			again.close();
		});
	});

	it('goes back to shared only when one site has entries', async () => {
		await inFile(async (open) => {
			const db = open();
			app = await createApp({ config: two, db });
			token = undefined;
			token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
			await send('POST', '/api/posts?site=main', { title: 'A' });
			await send('POST', '/api/posts?site=shop', { title: 'B' });
			db.close();
			const shared = defineConfig({
				...two,
				collections: [{ ...two.collections[0], shared: true }, two.collections[1]],
			});
			const again = open();
			await expect(() => createApp({ config: shared, db: again })).rejects.toThrow('no longer per site');
			again.close();
		});
	});
});

describe('two-factor codes', () => {
	const secret = Buffer.from('12345678901234567890');

	it('computes the HOTP values of RFC 4226 and the TOTP values of RFC 6238', () => {
		expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((step) => totp(secret, step))).toEqual([
			'755224',
			'287082',
			'359152',
			'969429',
			'338314',
			'254676',
			'287922',
			'162583',
			'399871',
			'520489',
		]);
		expect(
			[59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000].map((t) => totp(secret, Math.floor(t / 30))),
		).toEqual(['287082', '081804', '050471', '005924', '279037', '353130']);
	});

	it('writes base32 as RFC 4648 does, without padding', () => {
		expect(['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar'].map((s) => base32(Buffer.from(s)))).toEqual([
			'',
			'MY',
			'MZXQ',
			'MZXW6',
			'MZXW6YQ',
			'MZXW6YTB',
			'MZXW6YTBOI',
		]);
		expect(base32(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
	});
});

describe('two-factor login', () => {
	let db: DatabaseSync;
	const start = new Date('2026-12-05T12:00:00Z').getTime();

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(start);
		db = openDb(':memory:');
		app = await createApp({ config, db });
		token = undefined;
		token = (await json(send('POST', '/api/auth/setup', admin), 201)).token;
	});
	afterEach(() => void vi.useRealTimers());

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	async function json(request: Response | Promise<Response>, status = 200): Promise<any> {
		const res = await request;
		expect(res.status).toBe(status);
		return res.json();
	}
	const later = (seconds = 30) => vi.setSystemTime(Date.now() + seconds * 1000);
	/** The code the user's app shows now. */
	const code = (email = admin.email) => {
		const row = db.prepare('SELECT totp_secret FROM users WHERE email = ?').get(email) as { totp_secret: string };
		return totp(Buffer.from(row.totp_secret, 'base64'), Math.floor(Date.now() / 30_000));
	};
	const wrong = () => String((Number(code()) + 500_000) % 1_000_000).padStart(6, '0');
	const enable = async (email = admin.email, as = token) => {
		await json(send('POST', '/api/auth/two-factor/setup', undefined, as));
		return (
			await json(
				send(
					'POST',
					'/api/auth/two-factor/enable',
					{ code: code(email), password: email === admin.email ? admin.password : 'editor password' },
					as,
				),
			)
		).backupCodes as string[];
	};
	const password = () => json(send('POST', '/api/auth/login', admin, ''));
	const withCode = (ticket: string, value: string) => send('POST', '/api/auth/login/code', { ticket, code: value }, '');
	const actions = () =>
		db.prepare('SELECT action, details FROM audit_log').all() as { action: string; details: string | null }[];

	it('is set up with a secret, a QR code and a first code', async () => {
		const setup = await json(send('POST', '/api/auth/two-factor/setup'));
		const row = db.prepare('SELECT totp_secret FROM users').get() as { totp_secret: string };
		expect(setup.secret).toBe(base32(Buffer.from(row.totp_secret, 'base64')));
		expect(setup.uri).toContain(`secret=${setup.secret}&issuer=brace-cms`);
		expect((await json(get('/api/auth/two-factor'))).setup.qr).toMatch(/^<svg/);

		await json(send('POST', '/api/auth/two-factor/enable', { code: wrong(), password: admin.password }), 400);
		const { backupCodes } = await json(
			send('POST', '/api/auth/two-factor/enable', { code: code(), password: admin.password }),
		);
		expect(backupCodes).toHaveLength(10);
		for (const backup of backupCodes) expect(backup).toMatch(/^\d{5}-\d{5}$/);
		expect(await json(get('/api/auth/two-factor'))).toMatchObject({ enabled: true, backupCodes: 10, setup: null });
		await json(send('POST', '/api/auth/two-factor/setup'), 409);
	});

	it('is turned on and off only with the password, which also ends the other sessions', async () => {
		const second = (await password()).token as string;
		await json(send('POST', '/api/auth/two-factor/setup'));
		await json(send('POST', '/api/auth/two-factor/enable', { code: code() }), 401);
		await json(send('POST', '/api/auth/two-factor/enable', { code: code(), password: 'wrong password' }), 401);
		expect((await send('GET', '/api/auth/me', undefined, second)).status).toBe(200);
		const { backupCodes } = await json(
			send('POST', '/api/auth/two-factor/enable', { code: code(), password: admin.password }),
		);
		expect((await send('GET', '/api/auth/me', undefined, second)).status).toBe(401);
		expect((await send('GET', '/api/auth/me')).status).toBe(200);
		expect((await send('POST', '/api/auth/two-factor/disable', { code: backupCodes[0] })).status).toBe(401);
		expect(
			(await send('POST', '/api/auth/two-factor/disable', { code: backupCodes[0], password: admin.password })).status,
		).toBe(204);
	});

	it('replaces backup codes and turns off only with a code', async () => {
		const old = await enable();
		later();
		const fresh = (await json(send('POST', '/api/auth/two-factor/backup-codes', { code: code() })))
			.backupCodes as string[];
		expect(fresh).not.toEqual(old);
		expect((await withCode((await password()).ticket, old[0])).status).toBe(401);

		expect(
			(await send('POST', '/api/auth/two-factor/disable', { code: wrong(), password: admin.password })).status,
		).toBe(400);
		expect(
			(await send('POST', '/api/auth/two-factor/disable', { code: fresh[0], password: admin.password })).status,
		).toBe(204);
		expect((await password()).token).toBeTypeOf('string');
	});

	it('asks for a code after the password, and takes each code once', async () => {
		await enable();
		const first = await password();
		expect(first).toEqual({ twoFactor: true, ticket: expect.any(String) });
		// the code that turned it on is used up
		expect((await withCode(first.ticket, code())).status).toBe(401);
		later();
		const used = code();
		const session = await json(withCode(first.ticket, used));
		await json(send('GET', '/api/auth/me', undefined, session.token));
		// the ticket and the code are both spent
		expect(await json(withCode(first.ticket, used), 401)).toEqual({ error: 'login_expired' });
		expect(await json(withCode((await password()).ticket, used), 401)).toEqual({ error: 'invalid_code' });

		const log = actions();
		expect(log.map((a) => a.action)).toContain('auth.login_password');
		expect(log).toContainEqual({ action: 'auth.login', details: '{"twoFactor":"app"}' });
		expect(log).toContainEqual({ action: 'auth.login_failed', details: '{"step":"code"}' });
	});

	it('takes a backup code once, with or without the dash', async () => {
		const [one, two] = await enable();
		await json(withCode((await password()).ticket, one));
		expect((await withCode((await password()).ticket, one)).status).toBe(401);
		await json(withCode((await password()).ticket, two.replace('-', '')));
		expect(await json(get('/api/auth/two-factor'))).toMatchObject({ backupCodes: 8 });
	});

	it('counts wrong codes toward the login limit, which the password does not reset', async () => {
		await enable();
		later();
		const { ticket } = await password();
		for (let i = 0; i < 4; i++) expect((await withCode(ticket, wrong())).status).toBe(401);
		const again = await password();
		expect((await withCode(again.ticket, wrong())).status).toBe(401);
		expect((await withCode(again.ticket, code())).status).toBe(429);
		expect((await send('POST', '/api/auth/login', admin, '')).status).toBe(429);
	});

	it('lets a ticket lapse after five minutes', async () => {
		await enable();
		const { ticket } = await password();
		later(301);
		expect(await json(withCode(ticket, code()), 401)).toEqual({ error: 'login_expired' });
		expect(await json(withCode('nonsense', code()), 401)).toEqual({ error: 'login_expired' });
	});

	it('still asks for the code after a password reset link', async () => {
		await enable();
		later();
		const id = (await json(get('/api/users'))).users[0].id;
		const link = await json(send('POST', `/api/users/${id}/reset`), 201);
		const reset = await json(send('POST', `/api/auth/invite/${link.token}`, { password: 'another password' }, ''));
		expect(reset).toEqual({ twoFactor: true, ticket: expect.any(String) });
		expect((await json(withCode(reset.ticket, code()))).token).toBeTypeOf('string');
	});

	it('can be required of everyone, and reset by an admin', async () => {
		const link = await json(send('POST', '/api/users/invites', { email: 'ed@example.com', role: 'editor' }), 201);
		const joined = await json(send('POST', `/api/auth/invite/${link.token}`, { password: 'editor password' }, ''), 201);
		const editor = joined.token as string;
		const key = (await json(send('POST', '/api/keys', { name: 'site', access: 'read' }), 201)).key as string;

		expect(await json(send('PUT', '/api/users/two-factor', { required: true }), 409)).toEqual({
			error: 'own_two_factor',
		});
		await enable();
		await json(send('PUT', '/api/users/two-factor', { required: true }));
		const listed = await json(get('/api/users'));
		expect(listed.twoFactorRequired).toBe(true);
		expect(listed.users.map((u: { twoFactor: boolean }) => u.twoFactor)).toEqual([true, false]);

		expect(await json(send('GET', '/api/posts', undefined, editor), 403)).toEqual({ error: 'two_factor_setup' });
		expect((await json(send('GET', '/api/auth/me', undefined, editor))).twoFactor).toEqual({
			enabled: false,
			required: true,
		});
		expect((await send('GET', '/api/posts', undefined, key)).status).toBe(200);
		const [backup] = await enable('ed@example.com', editor);
		expect((await send('GET', '/api/posts', undefined, editor)).status).toBe(200);
		expect((await send('DELETE', `/api/users/${joined.user.id}/two-factor`, undefined, editor)).status).toBe(403);
		expect(
			(await send('POST', '/api/auth/two-factor/disable', { code: backup, password: 'editor password' }, editor))
				.status,
		).toBe(204);
		expect((await send('GET', '/api/posts', undefined, editor)).status).toBe(403);

		await enable('ed@example.com', editor);
		expect((await send('DELETE', `/api/users/${listed.users[0].id}/two-factor`)).status).toBe(409);
		expect((await send('DELETE', `/api/users/${joined.user.id}/two-factor`)).status).toBe(204);
		const login = await json(
			send('POST', '/api/auth/login', { email: 'ed@example.com', password: 'editor password' }, ''),
		);
		expect(login.token).toBeTypeOf('string');
		expect(actions().map((a) => a.action)).toEqual(
			expect.arrayContaining(['user.two_factor_required', 'user.two_factor_reset']),
		);
	});
});

describe('two-factor columns', () => {
	it('are added to the users of an older database, once', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-2fa-'));
		const file = join(dir, 'old.db');
		const old = new DatabaseSync(file);
		old.exec(
			'CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL)',
		);
		old.close();
		for (let i = 0; i < 2; i++) {
			const db = openDb(file);
			const columns = (db.prepare("SELECT name FROM pragma_table_info('users')").all() as { name: string }[]).map(
				(c) => c.name,
			);
			expect(columns).toEqual(expect.arrayContaining(['totp_secret', 'totp_enabled_at', 'totp_step', 'backup_codes']));
			db.close();
		}
		rmSync(dir, { recursive: true, force: true });
	});
});

describe('filtering', () => {
	const titles = async (query: Record<string, string>) => {
		const res = await get(`/api/posts?${new URLSearchParams({ sort: 'title', ...query })}`);
		expect(res.status).toBe(200);
		return ((await res.json()) as { docs: { title: string }[] }).docs.map((d) => d.title);
	};
	let ann: string;

	beforeEach(async () => {
		ann = (await create('authors', { name: 'Ann' })).id;
		await create('posts', {
			title: 'a',
			category: 'news',
			readingTime: 3,
			featured: true,
			publishedOn: '2026-01-10',
			author: ann,
		});
		await create('posts', {
			title: 'b_1',
			category: 'guide',
			readingTime: 8,
			video: 'https://example.com/v',
			publishedOn: '2026-03-01',
		});
		await create('posts', { title: 'c', featured: false });
	});

	it('filters by each kind of field', async () => {
		const cases: [Record<string, string>, string[]][] = [
			[{ 'where[category][eq]': 'news' }, ['a']],
			[{ 'where[category][ne]': 'news' }, ['b_1', 'c']],
			[{ 'where[category][in]': 'news,guide' }, ['a', 'b_1']],
			// a list of none matches none, not the entries whose value is the empty text
			[{ 'where[id][in]': '' }, []],
			[{ 'where[category][nin]': 'news' }, ['b_1', 'c']],
			[{ 'where[readingTime][lt]': '8' }, ['a']],
			[{ 'where[readingTime][gte]': '8' }, ['b_1']],
			[{ 'where[featured][eq]': 'true' }, ['a']],
			[{ 'where[featured][ne]': 'true' }, ['b_1', 'c']],
			[{ 'where[publishedOn][gte]': '2026-02-01' }, ['b_1']],
			[{ 'where[author][eq]': ann }, ['a']],
			[{ 'where[author][exists]': 'false' }, ['b_1', 'c']],
			[{ 'where[title][contains]': '_' }, ['b_1']],
			[{ 'where[createdAt][gte]': '2000-01-01', 'where[category][exists]': 'true' }, ['a', 'b_1']],
			[{ 'where[title][contains]': 'b', q: 'b', 'where[readingTime][gt]': '1' }, ['b_1']],
			[{ 'where[title][eq]': "x' OR '1'='1" }, []],
		];
		for (const [query, expected] of cases) expect(await titles(query), JSON.stringify(query)).toEqual(expected);
		const all = (await (await get('/api/posts?sort=title')).json()) as { docs: { id: string }[] };
		expect(await titles({ 'where[id][in]': `${all.docs[0].id},${all.docs[2].id}` })).toEqual(['a', 'c']);
		const paged = await (await get('/api/posts?where[category][exists]=true&limit=1')).json();
		expect(paged).toMatchObject({ total: 2, limit: 1 });
	});

	it('refuses what it can’t filter on', async () => {
		const res = await get(
			`/api/posts?${new URLSearchParams({ 'where[nope][eq]': '1', "where[title') OR 1=1 --][eq]": '1' })}`,
		);
		expect(res.status).toBe(400);
		expect(Object.keys(((await res.json()) as { issues: object }).issues)).toEqual([
			'where[nope][eq]',
			"where[title') OR 1=1 --][eq]",
		]);
	});

	it('looks only at what the caller sees: the published copy, unless drafts are asked for', async () => {
		const found = (await (await get('/api/posts?where[title][eq]=a')).json()) as { docs: { id: string }[] };
		await send('PATCH', `/api/posts/${found.docs[0].id}`, { readingTime: 99 });
		await send('POST', '/api/posts', { title: 'unpublished', readingTime: 99 });
		const key = ((await (await send('POST', '/api/keys', { name: 'site', access: 'read' })).json()) as { key: string })
			.key;
		const published = await (await send('GET', '/api/posts?where[readingTime][eq]=99', undefined, key)).json();
		expect(published).toMatchObject({ total: 0 });
		expect(await titles({ 'where[readingTime][eq]': '99', draft: '1' })).toEqual(['a', 'unpublished']);
	});

	it('matches the ids a relation to several entries holds', async () => {
		const cfg = defineConfig({
			collections: [
				{ slug: 'tags', fields: [{ name: 'name', type: 'text' }] },
				{
					slug: 'notes',
					fields: [
						{ name: 'title', type: 'text' },
						{ name: 'tags', type: 'relation', to: 'tags', many: true },
					],
				},
			],
		});
		app = await createApp({ config: cfg, db: openDb(':memory:') });
		token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
		const x = (await create('tags', { name: 'x' })).id;
		const y = (await create('tags', { name: 'y' })).id;
		await create('notes', { title: 'both', tags: [x, y] });
		await create('notes', { title: 'one', tags: [y] });
		await create('notes', { title: 'none' });
		const notes = async (op: string, value: string) =>
			(
				(await (await get(`/api/notes?sort=title&where[tags][${op}]=${value}`)).json()) as { docs: { title: string }[] }
			).docs.map((d) => d.title);
		expect(await notes('contains', x)).toEqual(['both']);
		expect(await notes('in', `${x},${y}`)).toEqual(['both', 'one']);
		expect(await notes('nin', x)).toEqual(['none', 'one']);
		expect(await notes('exists', 'false')).toEqual(['none']);
	});
});

describe('relation depth and select', () => {
	const cfg = defineConfig({
		collections: [
			{
				slug: 'people',
				useAsTitle: 'name',
				access: { read: 'public' },
				fields: [
					{ name: 'name', type: 'text', required: true },
					{ name: 'manager', type: 'relation', to: 'people' },
					{ name: 'secret', type: 'text', access: { read: ({ user }) => user !== null } },
				],
			},
		],
	});
	const ids: Record<string, string> = {};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const read = async (path: string, as = ''): Promise<any> => (await send('GET', path, undefined, as)).json();

	beforeEach(async () => {
		app = await createApp({ config: cfg, db: openDb(':memory:') });
		token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
		// e manages nobody; a is managed by b, and so on up to e
		let manager: string | undefined;
		for (const name of ['e', 'd', 'c', 'b', 'a']) {
			manager = ids[name] = (await create('people', { name, manager, secret: 's' })).id;
		}
	});

	it('fills relations up to three levels', async () => {
		const three = await read(`/api/people/${ids.a}?depth=3`);
		expect(three.manager.manager.manager.name).toBe('d');
		expect(three.manager.manager.manager.manager).toBe(ids.e);
		expect(JSON.stringify(three)).not.toContain('secret');
		expect((await read(`/api/people/${ids.a}?depth=2`)).manager.manager.manager).toBe(ids.d);
		expect((await read(`/api/people/${ids.a}?depth=0`)).manager).toBe(ids.b);
		expect((await read(`/api/people/${ids.a}`)).manager).toBe(ids.b);

		await send('POST', `/api/people/${ids.c}/unpublish`);
		expect((await read(`/api/people/${ids.a}?depth=2`)).manager.manager).toBeNull();
		expect((await read(`/api/people/${ids.a}?depth=2&draft=1`, token)).manager.manager.name).toBe('c');
		for (const depth of ['4', 'true', '-1']) {
			expect(await read(`/api/people?depth=${depth}`)).toMatchObject({ issues: { depth: ['Must be 0, 1, 2 or 3'] } });
		}
	});

	it('returns only the fields selected', async () => {
		const keys = async (query: string) => Object.keys(await read(`/api/people/${ids.a}?${query}`)).sort();
		expect(await keys('select=name')).toEqual(['id', 'name']);
		expect(await keys('select=name,secret,publishedAt')).toEqual(['id', 'name', 'publishedAt']);
		expect((await read(`/api/people/${ids.a}?select=manager&depth=1`)).manager.name).toBe('b');
		expect((await read('/api/people?select=name&sort=name')).docs[0]).toEqual({ id: ids.a, name: 'a' });
		expect(await read('/api/people?select=nope')).toMatchObject({ issues: { select: ['Unknown field "nope"'] } });
	});
});

describe('CORS', () => {
	const site = 'https://www.example.com';
	const from = (origin: string, method = 'GET') =>
		app.request('/api/posts', {
			method,
			headers: { origin, ...(method === 'OPTIONS' ? { 'access-control-request-method': 'GET' } : {}) },
		});

	it('is off without cors in the config', async () => {
		expect((await from(site)).headers.get('access-control-allow-origin')).toBeNull();
	});

	it('lets the listed origins read, preflights included, without credentials', async () => {
		app = await createApp({ config: defineConfig({ ...config, cors: { origins: [site] } }), db: openDb(':memory:') });
		const read = await from(site);
		expect(read.status).toBe(200);
		expect(read.headers.get('access-control-allow-origin')).toBe(site);
		expect(read.headers.get('access-control-allow-credentials')).toBeNull();
		const preflight = await from(site, 'OPTIONS');
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get('access-control-allow-headers')).toBe('Authorization,Content-Type,If-Match');
		expect((await from('https://other.example')).headers.get('access-control-allow-origin')).toBeNull();
	});
});

describe('admin theme', () => {
	it('is told to the login page and to whoever signs in', async () => {
		const app = await createApp({
			config: defineConfig({ collections: [], admin: { brandColor: '#1a237e' } }),
			db: openDb(':memory:'),
		});
		const status = (await (await app.request('/api/auth/status')).json()) as { theme: string };
		expect(status.theme).toContain('--primary:#1a237e');
		const setup = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'a@example.com', password: 'correct horse' }),
		});
		const { token } = (await setup.json()) as { token: string };
		const me = (await (
			await app.request('/api/auth/me', { headers: { authorization: `Bearer ${token}` } })
		).json()) as { theme: string };
		expect(me.theme).toBe(status.theme);
	});
});
