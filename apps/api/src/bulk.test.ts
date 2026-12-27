import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			workflow: { stages: [{ name: 'draft' }, { name: 'review' }] },
			access: { delete: ({ doc }) => doc?.title !== 'Kept' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'featured', type: 'boolean' },
			],
		},
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown, auth = token) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};
const make = async (title: string) => (await send('POST', '/api/posts', { title })).body.id as string;
const bulk = (body: object, auth?: string) => send('POST', '/api/posts/bulk', body, auth);

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }, '')).body
		.token;
});

describe('bulk actions', () => {
	it('publishes, sets a field, moves stage and trashes several entries', async () => {
		const ids = [await make('One'), await make('Two')];
		expect((await bulk({ ids, action: 'set', data: { featured: true } })).body.results.map((r: any) => r.ok)).toEqual([
			true,
			true,
		]);
		await bulk({ ids, action: 'stage', stage: 'review' });
		await bulk({ ids, action: 'publish' });
		const docs = (await send('GET', '/api/posts?draft=1')).body.docs;
		expect(docs.map((d: any) => [d.featured, d.status])).toEqual([
			[true, 'published'],
			[true, 'published'],
		]);
		await bulk({ ids, action: 'unpublish' });
		expect((await send('GET', '/api/posts')).body.total).toBe(0);
		await bulk({ ids, action: 'trash' });
		expect((await send('GET', '/api/trash')).body).toHaveLength(2);
		// each entry has its own line
		const rows = (await send('GET', '/api/audit?limit=100')).body.docs;
		expect(rows.filter((r: any) => r.action === 'entry.delete')).toHaveLength(2);
	});

	it('checks each entry and answers for each', async () => {
		const [kept, gone] = [await make('Kept'), await make('Gone')];
		const { results } = (await bulk({ ids: [kept, gone, 'nope'], action: 'trash' })).body;
		expect(results.map((r: any) => [r.ok, r.status])).toEqual([
			[false, 403],
			[true, 204],
			[false, 404],
		]);
		const invalid = (await bulk({ ids: [kept], action: 'set', data: { title: '' } })).body.results[0];
		expect(invalid).toMatchObject({ ok: false, status: 400, error: 'invalid' });
	});

	it('refuses bad requests and strangers', async () => {
		const id = await make('One');
		for (const body of [
			{},
			{ ids: [], action: 'publish' },
			{ ids: [id], action: 'drop' },
			{ ids: ['..'], action: 'publish' },
			{ ids: ['a/b'], action: 'trash' },
			{ ids: [id], action: 'set' },
			{ ids: [id], action: 'stage' },
		]) {
			expect((await bulk(body)).status, JSON.stringify(body)).toBe(400);
		}
		expect((await bulk({ ids: [id], action: 'publish' }, '')).status).toBe(401);
	});
});

describe('saved views', () => {
	const view = { collection: 'posts', name: 'Newest', query: 'sort=-createdAt', columns: ['featured'] };

	it('keeps them per user, or shared by an admin', async () => {
		const own = await send('POST', '/api/views', view);
		expect(own.status).toBe(201);
		await send('POST', '/api/views', { ...view, name: 'All', shared: true });
		const list = (await send('GET', '/api/views?collection=posts')).body;
		expect(list.map((v: any) => [v.name, v.shared])).toEqual([
			['All', true],
			['Newest', false],
		]);
		expect((await send('DELETE', `/api/views/${own.body.id}`)).status).toBe(200);
		expect((await send('GET', '/api/views?collection=posts')).body).toHaveLength(1);
	});

	it('refuses bad ones and keys', async () => {
		expect((await send('POST', '/api/views', { ...view, name: ' ' })).status).toBe(400);
		expect((await send('POST', '/api/views', { ...view, collection: 'nope' })).status).toBe(404);
		expect((await send('GET', '/api/views?collection=posts', undefined, '')).status).toBe(401);
	});
});
