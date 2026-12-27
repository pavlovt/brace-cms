import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig, type Field } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { pathsTo } from './references.ts';

const person: Field = { name: 'person', type: 'relation', to: 'authors' };

describe('pathsTo', () => {
	const fields: Field[] = [
		{ name: 'author', type: 'relation', to: 'authors' },
		{ name: 'editors', type: 'relation', to: 'authors', many: true },
		{ name: 'meta', type: 'group', fields: [person] },
		{ name: 'credits', type: 'array', fields: [person] },
		{ name: 'content', type: 'blocks', blocks: [{ slug: 'quote', fields: [person] }] },
		{ name: 'translator', type: 'relation', to: 'authors', localized: true },
		{ name: 'tag', type: 'relation', to: 'tags' },
		{ name: 'note', type: 'text' },
	];

	it('finds relations at any depth', () => {
		const doc = {
			author: 'a1',
			editors: ['a2', 'a1'],
			meta: { person: 'a1' },
			credits: [{ person: 'a2' }, { person: 'a1' }],
			content: [
				{ blockType: 'quote', person: 'a1' },
				{ blockType: 'gone', person: 'a1' },
			],
			translator: { en: 'a2', bg: 'a1' },
		};
		expect(pathsTo(fields, doc, 'authors', 'a1')).toEqual([
			'author',
			'editors',
			'meta.person',
			'credits.1.person',
			'content.0.person',
			'translator.bg',
		]);
	});

	it('leaves out text and relations to other collections', () => {
		expect(pathsTo(fields, { tag: 'a1', note: 'a1' }, 'authors', 'a1')).toEqual([]);
	});
});

const config = defineConfig({
	collections: [
		{
			slug: 'authors',
			fields: [
				{ name: 'name', type: 'text' },
				{ name: 'friend', type: 'relation', to: 'authors' },
			],
		},
		{
			slug: 'posts',
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{ name: 'ghost', type: 'relation', to: 'authors', access: { read: ({ key }) => key === null } },
			],
		},
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;

const send = (method: string, path: string, body?: unknown, as: string = token) =>
	app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const make = async (collection: string, body: unknown) => {
	const res = await send('POST', `/api/${collection}`, body);
	expect(res.status, await res.clone().text()).toBe(201);
	return ((await res.json()) as { id: string }).id;
};
const usedIn = async (id: string, as?: string) =>
	(await send('GET', `/api/authors/${id}/references`, undefined, as)).json();

describe('reverse relations', () => {
	let ana: string;
	beforeEach(async () => {
		app = await createApp({ config, db: openDb(':memory:') });
		const first = await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }, '');
		token = ((await first.json()) as { token: string }).token;
		ana = await make('authors', { name: 'Ana' });
	});

	it('lists the entries that point to one, drafts included', async () => {
		const post = await make('posts', { title: 'Hello', author: ana });
		expect(await usedIn(ana)).toEqual({
			docs: [{ collection: 'posts', id: post, title: 'Hello', status: 'draft', fields: ['author'] }],
			total: 1,
		});
	});

	it('counts entries a key can’t read without listing them', async () => {
		await make('posts', { title: 'Hello', author: ana });
		const created = await send('POST', '/api/keys', { name: 'k', access: 'write', collections: ['authors'] });
		expect(created.status).toBe(201);
		const { key } = (await created.json()) as { key: string };
		expect(await usedIn(ana, key)).toEqual({ docs: [], total: 1 });
		expect((await send('GET', `/api/authors/${ana}/references`, undefined, '')).status).toBe(401);
	});

	it('hides a reference made only through a field the caller can’t read', async () => {
		await make('posts', { title: 'Secret', ghost: ana });
		const created = await send('POST', '/api/keys', { name: 'k', access: 'write' });
		const { key } = (await created.json()) as { key: string };
		expect(await usedIn(ana, key)).toEqual({ docs: [], total: 1 });
		expect(((await usedIn(ana)) as { docs: unknown[] }).docs).toHaveLength(1);
	});

	it('refuses to delete a referenced entry unless forced', async () => {
		await make('posts', { title: 'Hello', author: ana });
		const refused = await send('DELETE', `/api/authors/${ana}`);
		expect([refused.status, await refused.json()]).toEqual([409, { error: 'referenced', total: 1 }]);
		expect((await send('DELETE', `/api/authors/${ana}?force=1`)).status).toBe(204);
	});

	it('deletes an entry that only points to itself, or is no longer pointed to', async () => {
		expect((await send('PATCH', `/api/authors/${ana}`, { friend: ana })).status).toBe(200);
		const post = await make('posts', { title: 'Hello', author: ana });
		expect((await send('PATCH', `/api/posts/${post}`, { author: null })).status).toBe(200);
		expect((await send('DELETE', `/api/authors/${ana}`)).status).toBe(204);
	});
});
