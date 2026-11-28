import { beforeEach, describe, expect, it } from 'vitest';
import config from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

let app: ReturnType<typeof createApp>;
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
	app = createApp({ config, db: openDb(':memory:') });
	token = undefined;
	const res = await send('POST', '/api/auth/setup', admin);
	token = ((await res.json()) as { token: string }).token;
});

const create = async (collection: string, body: unknown) => {
	const res = await send('POST', `/api/${collection}`, body);
	expect(res.status).toBe(201);
	return (await res.json()) as { id: string } & Record<string, unknown>;
};

describe('content API', () => {
	it('lists the collections', async () => {
		const res = await get('/api/collections');
		const body = (await res.json()) as { slug: string }[];
		expect(body.map((c) => c.slug)).toEqual(['authors', 'posts']);
	});

	it('creates, reads, updates and deletes an entry', async () => {
		const post = await create('posts', { title: 'Hello', featured: true });
		expect(post).toMatchObject({ title: 'Hello', featured: true });
		expect(post.createdAt).toBe(post.updatedAt);

		const read = await get(`/api/posts/${post.id}`);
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
		app = createApp({ config, db: openDb(':memory:') });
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
