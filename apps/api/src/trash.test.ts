import { defineConfig } from '@brace-cms/schema';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createTrash } from './trash.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { read: 'public', create: () => mayCreate },
			path: (doc) => `/blog/${doc.slug}`,
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'slug', type: 'slug' },
			],
		},
	],
});

let mayCreate = true;
let db: ReturnType<typeof openDb>;
let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown, auth = true) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};
const make = async () => (await send('POST', '/api/posts?publish=1', { title: 'One' })).body;
const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeEach(async () => {
	mayCreate = true;
	db = openDb(':memory:');
	app = await createApp({ config, db });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});

describe('trash', () => {
	it('keeps a deleted entry, out of every read', async () => {
		const post = await make();
		expect((await send('DELETE', `/api/posts/${post.id}`)).status).toBe(204);
		expect((await send('GET', `/api/posts/${post.id}`)).status).toBe(404);
		expect((await send('GET', '/api/posts?draft=1&search=One')).body.total).toBe(0);
		const [item] = (await send('GET', '/api/trash')).body;
		expect(item).toMatchObject({ collection: 'posts', id: post.id, title: 'One', deletedBy: 'admin@example.com' });
		expect(Date.parse(item.expiresAt) - Date.parse(item.deletedAt)).toBe(30 * 86_400_000);
		expect((await send('GET', '/api/trash', undefined, false)).status).toBe(401);
	});

	it('is not restored by someone the create rule refuses', async () => {
		const post = await make();
		await send('DELETE', `/api/posts/${post.id}`);
		mayCreate = false;
		expect((await send('POST', `/api/trash/posts/${post.id}/restore`)).status).toBe(403);
		expect((await send('GET', '/api/trash')).body).toHaveLength(1);
	});

	it('restores it as a draft with its history', async () => {
		const post = await make();
		await send('DELETE', `/api/posts/${post.id}`);
		expect((await send('POST', `/api/trash/posts/${post.id}/restore`)).status).toBe(200);
		const back = (await send('GET', `/api/posts/${post.id}?draft=1`)).body;
		expect(back).toMatchObject({ title: 'One', slug: 'one', status: 'draft' });
		expect((await send('GET', `/api/posts/${post.id}`, undefined, false)).status).toBe(404);
		expect((await send('GET', `/api/posts/${post.id}/versions`)).body.length).toBeGreaterThan(0);
		expect((await send('GET', '/api/trash')).body).toEqual([]);
	});

	it('frees the unique values, and checks them again on restore', async () => {
		const post = await make();
		await send('DELETE', `/api/posts/${post.id}`);
		const other = await make();
		expect(other.slug).toBe('one');
		const refused = await send('POST', `/api/trash/posts/${post.id}/restore`);
		expect(refused.status).toBe(400);
		expect(Object.keys(refused.body.issues)).toEqual(['slug']);
		expect((await send('GET', '/api/trash')).body).toHaveLength(1);
	});

	it('removes for good when asked, or after its days', async () => {
		const [a, b] = [await make(), (await send('POST', '/api/posts', { title: 'Two' })).body];
		await send('DELETE', `/api/posts/${a.id}`);
		await send('DELETE', `/api/posts/${b.id}`);
		expect((await send('DELETE', `/api/trash/posts/${a.id}`)).status).toBe(200);
		expect(count('trash')).toBe(1);
		createTrash(db).purge(Date.now() + 31 * 86_400_000);
		expect([count('trash'), count('versions')]).toEqual([0, 0]);
		const c = await make();
		await send('DELETE', `/api/posts/${c.id}`);
		expect((await send('DELETE', '/api/trash')).body).toEqual({ total: 1 });
		expect(() => defineConfig({ trash: { days: 0 }, collections: [] })).toThrow('trash.days');
	});

	it('removes the redirects and comments of an entry it removes for good', async () => {
		const [a, b] = [await make(), (await send('POST', '/api/posts?publish=1', { title: 'Two' })).body];
		for (const post of [a, b]) {
			await send('PATCH', `/api/posts/${post.id}?publish=1`, { slug: `${post.slug}-moved` });
			await send('POST', `/api/posts/${post.id}/comments`, { body: 'Looks good' });
			await send('DELETE', `/api/posts/${post.id}`);
		}
		const of = (table: string, id: string) =>
			(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE entry_id = ?`).get(id) as { n: number }).n;
		expect([of('redirects', a.id), of('comments', a.id)]).toEqual([1, 1]);
		await send('DELETE', `/api/trash/posts/${a.id}`);
		expect([of('redirects', a.id), of('comments', a.id)]).toEqual([0, 0]);
		expect([of('redirects', b.id), of('comments', b.id)]).toEqual([1, 1]);
	});

	it('removes nothing of an entry when its removal for good fails half way', async () => {
		const a = await make();
		await send('PATCH', `/api/posts/${a.id}?publish=1`, { slug: `${a.slug}-moved` });
		await send('POST', `/api/posts/${a.id}/comments`, { body: 'Looks good' });
		await send('DELETE', `/api/posts/${a.id}`);
		const before = ['trash', 'versions', 'redirects', 'comments'].map(count);
		expect(before.every((n) => n > 0)).toBe(true);
		// the last statement of the removal fails
		db.exec("CREATE TRIGGER boom BEFORE DELETE ON comments BEGIN SELECT RAISE(ABORT, 'boom'); END");
		expect(() => createTrash(db).purge(Date.now() + 31 * 86_400_000)).toThrow('boom');
		expect(['trash', 'versions', 'redirects', 'comments'].map(count)).toEqual(before);
		expect(() => createTrash(db).drop('posts', a.id)).toThrow('boom');
		expect(['trash', 'versions', 'redirects', 'comments'].map(count)).toEqual(before);
		db.exec('DROP TRIGGER boom');
		createTrash(db).purge(Date.now() + 31 * 86_400_000);
		expect(['trash', 'versions', 'redirects', 'comments'].map(count)).toEqual([0, 0, 0, 0]);
	});

	it('purges at most once an hour', async () => {
		const trash = createTrash(db);
		const later = Date.now() + 31 * 86_400_000;
		await send('DELETE', `/api/posts/${(await make()).id}`);
		trash.purge(later);
		expect(count('trash')).toBe(0);
		await send('DELETE', `/api/posts/${(await make()).id}`);
		trash.purge(later + 3_599_999);
		expect(count('trash')).toBe(1);
		trash.purge(later + 3_600_000);
		expect(count('trash')).toBe(0);
	});
});
