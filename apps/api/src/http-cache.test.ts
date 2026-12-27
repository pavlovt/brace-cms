import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			access: { read: 'public' },
			cache: { maxAge: 60 },
			fields: [{ name: 'title', type: 'text', required: true }],
		},
		{ slug: 'pages', access: { read: 'public' }, fields: [{ name: 'title', type: 'text', required: true }] },
	],
});

async function setup() {
	const app = await createApp({ config, db: openDb(':memory:') });
	const res = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await res.json()) as { token: string };
	const as = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
	const made = await app.request('/api/posts?publish=1', {
		method: 'POST',
		headers: as,
		body: JSON.stringify({ title: 'Hello' }),
	});
	await app.request('/api/pages?publish=1', { method: 'POST', headers: as, body: JSON.stringify({ title: 'About' }) });
	return { app, as, id: ((await made.json()) as { id: string }).id };
}

describe('HTTP caching of published reads', () => {
	it('answers 304 to a matching If-None-Match, for a list and for one entry', async () => {
		const { app, id } = await setup();
		for (const path of ['/api/posts', `/api/posts/${id}`]) {
			const first = await app.request(path);
			const etag = first.headers.get('etag')!;
			expect(etag).toMatch(/^W\/"[\w-]+"$/);
			const again = await app.request(path, { headers: { 'if-none-match': etag } });
			expect(again.status).toBe(304);
			expect(await again.text()).toBe('');
			expect((await app.request(path, { headers: { 'if-none-match': 'W/"other"' } })).status).toBe(200);
		}
	});

	it('changes the ETag when the content, or what depth fills in, changes', async () => {
		const { app, as, id } = await setup();
		const before = (await app.request(`/api/posts/${id}`)).headers.get('etag');
		await app.request(`/api/posts/${id}?publish=1`, {
			method: 'PATCH',
			headers: as,
			body: JSON.stringify({ title: 'Changed' }),
		});
		expect((await app.request(`/api/posts/${id}`)).headers.get('etag')).not.toBe(before);
	});

	it('is public only for a collection that asks, and a request without a token', async () => {
		const { app, as, id } = await setup();
		expect((await app.request('/api/posts')).headers.get('cache-control')).toBe('public, max-age=60');
		expect((await app.request('/api/pages')).headers.get('cache-control')).toBe('private, no-cache');
		expect((await app.request('/api/posts', { headers: as })).headers.get('cache-control')).toBe('private, no-cache');
		expect((await app.request(`/api/posts/${id}`)).headers.get('vary')).toContain('Authorization');
	});

	it('leaves drafts their own version tag, and keeps them out of shared caches', async () => {
		const { app, as, id } = await setup();
		const draft = await app.request(`/api/posts/${id}?draft=1`, { headers: as });
		expect(draft.headers.get('etag')).toMatch(/^"/);
		expect(draft.headers.get('cache-control')).toBe('private, no-cache');
	});

	it('marks every answer to a signed-in caller as private', async () => {
		const { app, as } = await setup();
		for (const path of [
			'/api/auth/me',
			'/api/dashboard',
			'/api/collections',
			'/api/locales',
			'/api/sites',
			'/api/openapi.json',
			'/api/redirects',
			'/api/users',
			'/api/nothing-here',
		]) {
			const res = await app.request(path, { headers: as });
			expect(res.headers.get('cache-control'), path).toBe('private, no-cache');
			expect(res.headers.get('vary'), path).toContain('Authorization');
		}
		// a token that is refused, and a caller who is known by something else than a token
		const refused = await app.request('/api/collections', { headers: { authorization: 'Bearer nonsense' } });
		expect(refused.status).toBe(401);
		expect(refused.headers.get('cache-control')).toBe('private, no-cache');
	});

	it('marks the answers to an outside login as private', async () => {
		const app = await createApp({
			config: defineConfig({
				collections: config.collections,
				auth: {
					resolveUser: ({ request }) => {
						const email = request.headers.get('x-user');
						return email ? { email, role: 'editor' } : null;
					},
				},
			}),
			db: openDb(':memory:'),
		});
		for (const path of ['/api/auth/me', '/api/dashboard', '/api/collections']) {
			const res = await app.request(path, { headers: { 'x-user': 'eve@example.com' } });
			expect(res.status, path).toBe(200);
			expect(res.headers.get('cache-control'), path).toBe('private, no-cache');
		}
	});

	it('leaves the cache headers of an anonymous caller as they were', async () => {
		const { app } = await setup();
		for (const path of ['/api/collections', '/api/redirects']) {
			expect((await app.request(path)).headers.get('cache-control'), path).toBeNull();
		}
	});

	it('refuses a cache on a collection that is not public', () => {
		expect(() =>
			defineConfig({ collections: [{ slug: 'posts', cache: { maxAge: 5 }, fields: [{ name: 't', type: 'text' }] }] }),
		).toThrow("cache needs access.read to be 'public'");
	});
});
