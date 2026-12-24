// A forced delete leaves the ids in the relations that named the entry: no way of publishing may take a required one.
import { defineConfig } from '@brace-cms/schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{ slug: 'authors', useAsTitle: 'name', fields: [{ name: 'name', type: 'text', required: true }] },
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'author', type: 'relation', to: 'authors', required: true },
				{ name: 'editor', type: 'relation', to: 'authors' },
				{
					name: 'credits',
					type: 'array',
					fields: [{ name: 'who', type: 'relation', to: 'authors', many: true, required: true }],
				},
				// read by signed-in users only, not by API keys
				{
					name: 'payer',
					type: 'relation',
					to: 'authors',
					required: true,
					access: { read: ({ user }) => !!user },
				},
			],
		},
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown, as = token) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};
const author = async (name: string) => (await send('POST', '/api/authors?publish=1', { name })).body.id as string;
const forceDelete = async (id: string) => expect((await send('DELETE', `/api/authors/${id}?force=1`)).status).toBe(204);
const published = async () => (await send('GET', '/api/posts')).body.total as number;

let kept: string;
let gone: string;
const draft = async (data: Record<string, unknown>) => {
	const res = await send('POST', '/api/posts', { title: 'One', author: kept, payer: kept, ...data });
	expect(res.status).toBe(201);
	return res.body.id as string;
};

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
	kept = await author('Kept');
	gone = await author('Gone');
});

describe('publishing an entry whose required relation was deleted', () => {
	it('is refused by publish, bulk publish and a save that publishes', async () => {
		const id = await draft({ author: gone });
		await forceDelete(gone);
		const one = await send('POST', `/api/posts/${id}/publish`);
		expect(one.status).toBe(400);
		expect(one.body).toMatchObject({ error: 'invalid', issues: { author: [`No authors entry with id "${gone}"`] } });
		const bulk = await send('POST', '/api/posts/bulk', { ids: [id], action: 'publish' });
		expect(bulk.body.results[0]).toMatchObject({ ok: false, status: 400, error: 'invalid' });
		expect((await send('PATCH', `/api/posts/${id}?publish=1`, { author: gone })).status).toBe(400);
		// nor when the save leaves the dead relation out
		const partial = await send('PATCH', `/api/posts/${id}?publish=1`, { title: 'Two' });
		expect(partial.status).toBe(400);
		expect(partial.body.issues).toEqual({ author: [`No authors entry with id "${gone}"`] });
		expect(await published()).toBe(0);
	});

	it('is refused by a release', async () => {
		const id = await draft({ author: gone });
		const release = (await send('POST', '/api/releases', { name: 'R' })).body.id;
		await send('POST', `/api/releases/${release}/items`, { collection: 'posts', id, action: 'publish' });
		await forceDelete(gone);
		expect((await send('POST', `/api/releases/${release}/publish`)).status).toBe(422);
		expect(await published()).toBe(0);
	});

	it('is skipped by a scheduled publish', async () => {
		const id = await draft({ author: gone });
		const at = new Date(Date.now() + 150).toISOString();
		expect((await send('POST', `/api/posts/${id}/schedule`, { action: 'publish', at })).status).toBe(201);
		await forceDelete(gone);
		await vi.waitFor(
			async () => {
				const audit = (await send('GET', '/api/audit?limit=100')).body.docs;
				expect(audit.map((row: any) => row.action)).toContain('entry.publish_skipped');
			},
			{ timeout: 5000 },
		);
		expect(await published()).toBe(0);
	});

	it('looks inside lists, and does not tell an id the caller may not read', async () => {
		const listed = await draft({ credits: [{ who: [kept, gone] }] });
		const hidden = await draft({ payer: gone });
		await forceDelete(gone);
		expect((await send('POST', `/api/posts/${listed}/publish`)).body.issues).toEqual({
			'credits.0.who': [`No authors entry with id "${gone}"`],
		});
		const key = (await send('POST', '/api/keys', { name: 'k', access: 'write' })).body.key;
		const refused = await send('POST', `/api/posts/${hidden}/publish`, undefined, key);
		expect(refused.body.issues).toEqual({ payer: ['Required'] });
	});

	it('leaves an optional relation, and unpublishing, alone', async () => {
		const id = await draft({ editor: gone });
		await forceDelete(gone);
		expect((await send('POST', `/api/posts/${id}/publish`)).status).toBe(200);
		await forceDelete(kept);
		expect((await send('POST', `/api/posts/${id}/unpublish`)).status).toBe(200);
	});
});
