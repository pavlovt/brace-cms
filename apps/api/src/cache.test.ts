import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { tagHeaders } from './cache.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{ slug: 'authors', access: { read: 'public' }, cache: { maxAge: 60 }, fields: [{ name: 'name', type: 'text', required: true }] },
		{
			slug: 'posts',
			access: { read: 'public' },
			cache: { maxAge: 60 },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
		{ slug: 'pages', access: { read: 'public' }, fields: [{ name: 'title', type: 'text', required: true }] },
	],
});

async function setup() {
	const app = createApp({ config, db: openDb(':memory:') });
	const res = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await res.json()) as { token: string };
	const as = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
	const made = async (slug: string, body: unknown) =>
		((await (await app.request(`/api/${slug}?publish=1`, { method: 'POST', headers: as, body: JSON.stringify(body) })).json()) as { id: string }).id;
	const author = await made('authors', { name: 'Ann' });
	const post = await made('posts', { title: 'Hello', author });
	const page = await made('pages', { title: 'About' });
	return { app, as, author, post, page };
}

const tagsOf = (res: Response) => (res.headers.get('cache-tag') ?? '').split(',').filter(Boolean);

describe('cache tags on public cached reads', () => {
	it('puts the collection, the list and every entry in the body on an anonymous list', async () => {
		const { app, post } = await setup();
		const res = await app.request('/api/posts');
		expect(res.headers.get('cache-control')).toBe('public, max-age=60');
		expect(tagsOf(res)).toEqual(['collection:posts', `entry:posts:${post}`, 'list:posts', 'brace']);
		// the same tags for a CDN that reads Surrogate-Key, separated by spaces
		expect(res.headers.get('surrogate-key')).toBe(tagsOf(res).join(' '));
	});

	it('puts the entry, but no list, on one entry', async () => {
		const { app, post } = await setup();
		expect(tagsOf(await app.request(`/api/posts/${post}`))).toEqual(['collection:posts', `entry:posts:${post}`, 'brace']);
	});

	it('adds the entry a relation filled in by depth, and nothing for a relation left as an id', async () => {
		const { app, post, author } = await setup();
		expect(tagsOf(await app.request(`/api/posts/${post}?depth=1`))).toContain(`entry:authors:${author}`);
		expect(tagsOf(await app.request(`/api/posts?depth=1`))).toContain(`entry:authors:${author}`);
		expect(tagsOf(await app.request(`/api/posts/${post}`))).not.toContain(`entry:authors:${author}`);
	});

	it('sends no tags when the response is not public and cached', async () => {
		const { app, as, post, page } = await setup();
		const none = (res: Response) => {
			expect(res.headers.get('cache-tag')).toBeNull();
			expect(res.headers.get('surrogate-key')).toBeNull();
		};
		// a key or a user, a draft, and a collection that doesn't ask for a cache
		none(await app.request('/api/posts', { headers: as }));
		none(await app.request(`/api/posts/${post}?draft=1`, { headers: as }));
		none(await app.request(`/api/posts/${post}?depth=1`, { headers: { authorization: as.authorization } }));
		none(await app.request('/api/pages'));
		none(await app.request(`/api/pages/${page}`));
	});

	it('sends no tags with an API key either', async () => {
		const { app, as } = await setup();
		const key = ((await (await app.request('/api/keys', { method: 'POST', headers: as, body: JSON.stringify({ name: 'reader', access: 'read' }) })).json()) as {
			key: string;
		}).key;
		const res = await app.request('/api/posts', { headers: { authorization: `Bearer ${key}` } });
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-tag')).toBeNull();
		expect(res.headers.get('surrogate-key')).toBeNull();
	});

	it('tags the redirects of an anonymous reader, and keeps their cache-control as it was', async () => {
		const { app, as } = await setup();
		const anonymous = await app.request('/api/redirects');
		expect(anonymous.headers.get('cache-tag')).toBe('redirects,brace');
		expect(anonymous.headers.get('surrogate-key')).toBe('redirects brace');
		expect(anonymous.headers.get('cache-control')).toBeNull();
		expect((await app.request('/api/redirects', { headers: as })).headers.get('cache-tag')).toBeNull();
	});

	it('leaves no tag for an id or a slug that is a property of Object', async () => {
		const { app } = await setup();
		for (const path of ['/api/posts/constructor', '/api/posts/__proto__', '/api/constructor', '/api/__proto__', '/api/__proto__/constructor']) {
			const res = await app.request(path);
			expect(res.status, path).toBe(404);
			expect(res.headers.get('cache-tag'), path).toBeNull();
		}
		// and `sort` or `select` with such a name is refused, not tagged
		const sorted = await app.request('/api/posts?sort=constructor&select=__proto__');
		expect(sorted.status).toBe(400);
		expect(sorted.headers.get('cache-tag')).toBeNull();
	});
});

describe('tagHeaders', () => {
	it('always adds brace, last', () => {
		expect(tagHeaders(new Set())).toEqual({ 'cache-tag': 'brace', 'surrogate-key': 'brace' });
		expect(tagHeaders(new Set(['brace', 'collection:a']))['cache-tag']).toBe('collection:a,brace');
	});

	it('drops a tag that is not a safe header token', () => {
		const tags = new Set(['ok:1', 'two words', 'a,b', 'x\r\nset-cookie: a=b', '', 'é', 'a'.repeat(201), 'entry:posts:__proto__']);
		expect(tagHeaders(tags)['cache-tag']).toBe('ok:1,entry:posts:__proto__,brace');
	});

	it('keeps to 8000 bytes by leaving out the entry tags', () => {
		const tags = new Set(['collection:posts', 'list:posts']);
		for (let i = 0; i < 1000; i++) tags.add(`entry:posts:${String(i).padStart(26, '0')}`);
		const { 'cache-tag': tag, 'surrogate-key': key } = tagHeaders(tags);
		expect(tag).toBe('collection:posts,list:posts,brace');
		expect(key).toBe('collection:posts list:posts brace');
		// under the cap everything stays
		const few = new Set(['collection:posts', ...[...tags].filter((t) => t.startsWith('entry:')).slice(0, 10)]);
		expect(tagHeaders(few)['cache-tag'].split(',')).toHaveLength(12);
		expect(Buffer.byteLength(tagHeaders(few)['cache-tag'])).toBeLessThanOrEqual(8000);
	});
});
