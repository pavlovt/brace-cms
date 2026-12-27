import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig, validate } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'tags', type: 'tags', maxTags: 3, maxLength: 20 },
				{ name: 'hidden', type: 'tags', access: { read: () => false } },
			],
		},
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as any };
};

describe('tags', () => {
	beforeEach(async () => {
		app = await createApp({ config, db: openDb(':memory:') });
		token = '';
		token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token;
	});

	it('trims, drops empty ones and repeats, and keeps to the limits', async () => {
		const made = await send('POST', '/api/posts', { tags: [' sqlite ', '', 'cms', 'sqlite'] });
		expect(made.body.tags).toEqual(['sqlite', 'cms']);
		const [collection] = config.collections;
		for (const tags of [['a', 'b', 'c', 'd'], ['x'.repeat(21)], 'cms', [1]]) {
			expect(validate(collection, { tags }).ok, JSON.stringify(tags)).toBe(false);
		}
		const required = defineConfig({
			collections: [{ slug: 'p', fields: [{ name: 'tags', type: 'tags', required: true }] }],
		});
		expect(validate(required.collections[0], { tags: [' '] }).ok).toBe(false);
	});

	it('can be filtered and searched', async () => {
		await send('POST', '/api/posts', { title: 'One', tags: ['sqlite'] });
		await send('POST', '/api/posts', { title: 'Two', tags: ['hono'] });
		const titles = async (query: string) =>
			(await send('GET', `/api/posts?draft=1&${query}`)).body.docs.map((d: any) => d.title);
		expect(await titles('where[tags][contains]=sqlite')).toEqual(['One']);
		expect(await titles('where[tags][nin]=sqlite')).toEqual(['Two']);
		expect(await titles('search=hono')).toEqual(['Two']);
	});

	it('suggests the values in use', async () => {
		await send('POST', '/api/posts', { tags: ['sqlite', 'svelte'] });
		await send('POST', '/api/posts', { tags: ['sqlite', '100%'] });
		const suggest = async (query = '') => (await send('GET', `/api/posts/tags/tags${query}`)).body;
		expect(await suggest()).toEqual(['sqlite', '100%', 'svelte']);
		expect(await suggest('?q=SV')).toEqual(['svelte']);
		expect(await suggest('?q=%25')).toEqual(['100%']);
		expect((await send('GET', '/api/posts/tags/title')).status).toBe(404);
		expect((await send('GET', '/api/posts/tags/hidden')).status).toBe(404);
		token = '';
		expect((await send('GET', '/api/posts/tags/tags')).status).toBe(401);
	});
});
