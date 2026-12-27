import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const named = [
	{ name: 'title', type: 'text' as const },
	{ name: 'slug', type: 'slug' as const },
];
const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { read: 'public' },
			path: (doc) => `/blog/${doc.slug}`,
			fields: [...named],
		},
		{ slug: 'pages', useAsTitle: 'title', tree: true, access: { read: 'public' }, fields: [...named] },
		{ slug: 'secrets', useAsTitle: 'title', path: (doc) => `/secret/${doc.slug}`, fields: [...named] },
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown, auth = true) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	// a delete answers with no body
	return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};
const publish = async (collection: string, data: object) =>
	(await send('POST', `/api/${collection}?publish=1`, data)).body;
const rename = (collection: string, id: string, data: object) =>
	send('PATCH', `/api/${collection}/${id}?publish=1`, data);
const list = async (auth = false) =>
	(await send('GET', '/api/redirects', undefined, auth)).body.map((r: any) => `${r.from} ${r.to}`);

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});

describe('automatic redirects', () => {
	it('keeps old paths, always pointing at the current one', async () => {
		const post = await publish('posts', { title: 'One' });
		expect(await list()).toEqual([]);
		await rename('posts', post.id, { slug: 'two' });
		await rename('posts', post.id, { slug: 'three' });
		expect(await list()).toEqual(['/blog/one /blog/three', '/blog/two /blog/three']);
		await rename('posts', post.id, { slug: 'one' });
		expect(await list()).toEqual(['/blog/three /blog/one', '/blog/two /blog/one']);
	});

	it('waits for publishing, and leaves out unpublished and deleted entries', async () => {
		const post = await publish('posts', { title: 'One' });
		await send('PATCH', `/api/posts/${post.id}`, { slug: 'two' });
		expect(await list()).toEqual([]);
		await send('POST', `/api/posts/${post.id}/publish`);
		expect(await list()).toEqual(['/blog/one /blog/two']);
		await send('POST', `/api/posts/${post.id}/unpublish`);
		expect(await list()).toEqual([]);
		await send('POST', `/api/posts/${post.id}/publish`);
		expect(await list()).toEqual(['/blog/one /blog/two']);
		await send('DELETE', `/api/posts/${post.id}`);
		expect(await list()).toEqual([]);
	});

	it('drops one when another entry takes the path', async () => {
		const post = await publish('posts', { title: 'One' });
		await rename('posts', post.id, { slug: 'two' });
		await publish('posts', { title: 'One' });
		expect(await list()).toEqual([]);
	});

	it('follows a tree, with the entries under the one renamed', async () => {
		const about = await publish('pages', { title: 'About' });
		await publish('pages', { title: 'Team', parent: about.id });
		await rename('pages', about.id, { slug: 'company' });
		expect(await list()).toEqual(['/about /company', '/about/team /company/team']);
	});

	it('shows only what the caller may read', async () => {
		const secret = await publish('secrets', { title: 'One' });
		await rename('secrets', secret.id, { slug: 'two' });
		expect(await list()).toEqual([]);
		expect(await list(true)).toEqual(['/secret/one /secret/two']);
	});
});

describe('redirects made by hand', () => {
	const add = (body: object, auth = true) => send('POST', '/api/redirects', body, auth);

	it('adds and removes them', async () => {
		const made = await add({ from: '/old', to: 'https://example.com/new', status: 302 });
		expect(made.status).toBe(201);
		expect(await list()).toEqual(['/old https://example.com/new']);
		expect((await send('DELETE', `/api/redirects/${made.body.id}`)).status).toBe(200);
		expect(await list()).toEqual([]);
	});

	it('refuses bad ones, repeats, circles and strangers', async () => {
		for (const body of [
			{},
			{ from: 'old', to: '/new' },
			{ from: '/old', to: '//evil.example' },
			{ from: '/old', to: '/\\evil.example' },
			{ from: '/old', to: 'javascript:alert(1)' },
			{ from: '/a', to: '/b', status: 307 },
		]) {
			expect((await add(body)).status, JSON.stringify(body)).toBe(400);
		}
		expect((await add({ from: '/a', to: '/a' })).body.issues.to).toBeDefined();
		await add({ from: '/a', to: '/b' });
		expect((await add({ from: '/a', to: '/c' })).body.issues.from).toBeDefined();
		await add({ from: '/b', to: '/c' });
		expect((await add({ from: '/c', to: '/a' })).body.issues.to).toBeDefined();
		const post = await publish('posts', { title: 'One' });
		await rename('posts', post.id, { slug: 'two' });
		expect((await add({ from: '/blog/two', to: '/blog/one' })).body.issues.to).toBeDefined();
		expect((await add({ from: '/x', to: '/y' }, false)).status).toBe(401);
	});

	it('refuses one back to its own path, whatever follows # or ?', async () => {
		const refused = [
			{ from: '/y', to: '/y#top' },
			{ from: '/y', to: '/y?a=1' },
			{ from: '/y', to: '/y?a=1#top' },
			{ from: '/y?a=1', to: '/y?a=1#top' },
			{ from: '/y#top', to: '/y' },
		];
		for (const body of refused) expect((await add(body)).status, JSON.stringify(body)).toBe(400);
		// another path, another site, and a source that names a query going to a different one
		const allowed = [
			{ from: '/a', to: '/b#top' },
			{ from: '/c', to: 'https://example.com/c?a=1' },
			{ from: '/d?page=1', to: '/d' },
			{ from: '/e?page=1', to: '/e?page=2' },
		];
		for (const body of allowed) expect((await add(body)).status, JSON.stringify(body)).toBe(201);
		// round in a circle through another one
		expect((await add({ from: '/b', to: '/a?x=1' })).body.issues.to).toBeDefined();
		expect((await add({ from: '/d', to: '/d?page=1' })).body.issues.to).toBeDefined();
	});
});
