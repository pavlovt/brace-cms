import { beforeEach, describe, expect, it } from 'vitest';
import config from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

let app: ReturnType<typeof createApp>;

beforeEach(() => {
	app = createApp({ config, db: openDb(':memory:') });
});

const send = (method: string, path: string, body?: unknown) =>
	app.request(path, {
		method,
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});

const create = async (collection: string, body: unknown) => {
	const res = await send('POST', `/api/${collection}`, body);
	expect(res.status).toBe(201);
	return (await res.json()) as { id: string } & Record<string, unknown>;
};

describe('content API', () => {
	it('lists the collections', async () => {
		const res = await app.request('/api/collections');
		const body = (await res.json()) as { slug: string }[];
		expect(body.map((c) => c.slug)).toEqual(['authors', 'posts']);
	});

	it('creates, reads, updates and deletes an entry', async () => {
		const post = await create('posts', { title: 'Hello', featured: true });
		expect(post).toMatchObject({ title: 'Hello', featured: true });
		expect(post.createdAt).toBe(post.updatedAt);

		const read = await app.request(`/api/posts/${post.id}`);
		expect(await read.json()).toEqual(post);

		const patched = await send('PATCH', `/api/posts/${post.id}`, { title: 'Bye', featured: null });
		expect(patched.status).toBe(200);
		expect(await patched.json()).toMatchObject({ title: 'Bye', featured: null });

		expect((await send('DELETE', `/api/posts/${post.id}`)).status).toBe(204);
		expect((await app.request(`/api/posts/${post.id}`)).status).toBe(404);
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
			headers: { 'content-type': 'application/json' },
			body: '{',
		});
		expect(res.status).toBe(400);
	});

	it('returns 404 for an unknown collection', async () => {
		expect((await app.request('/api/nope')).status).toBe(404);
		expect((await app.request('/api/nope/1')).status).toBe(404);
	});

	it('checks and populates relations', async () => {
		const bad = await send('POST', '/api/posts', { title: 'x', author: 'missing' });
		expect(bad.status).toBe(400);

		const author = await create('authors', { name: 'Ana' });
		const post = await create('posts', { title: 'x', author: author.id });
		const res = await app.request(`/api/posts/${post.id}?depth=1`);
		expect(await res.json()).toMatchObject({ author: { id: author.id, name: 'Ana' } });
	});

	it('paginates, sorts and searches', async () => {
		for (const title of ['b', 'a', 'c', 'a_c']) await create('posts', { title });

		const sorted = await (await app.request('/api/posts?sort=title&limit=2&page=2')).json();
		expect(sorted).toMatchObject({ total: 4, page: 2, limit: 2 });
		expect(sorted.docs.map((d: { title: string }) => d.title)).toEqual(['b', 'c']);

		// `_` is matched literally, not as a LIKE wildcard
		const found = await (await app.request('/api/posts?q=a_')).json();
		expect(found.docs.map((d: { title: string }) => d.title)).toEqual(['a_c']);

		expect((await app.request('/api/posts?sort=nope')).status).toBe(400);
	});
});
