import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({ collections: [] });
let dir: string;
let db: ReturnType<typeof openDb>;

afterEach(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

describe('media folders and tags', () => {
	it('labels files without changing their addresses, and filters by the labels', async () => {
		dir = mkdtempSync(join(tmpdir(), 'brace-'));
		db = openDb(join(dir, 'cms.db'));
		const app = await createApp({ config, db });
		const setup = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
		});
		const { token } = (await setup.json()) as { token: string };
		const auth = { authorization: `Bearer ${token}` };
		const upload = async (name: string, folder?: string) => {
			const form = new FormData();
			form.set('file', new File(['text'], name, { type: 'text/plain' }));
			if (folder !== undefined) form.set('folder', folder);
			const res = await app.request('/api/media', { method: 'POST', headers: auth, body: form });
			return { status: res.status, body: (await res.json()) as any };
		};
		const patch = async (id: string, body: object) => {
			const res = await app.request(`/api/media/${id}`, {
				method: 'PATCH',
				headers: { ...auth, 'content-type': 'application/json' },
				body: JSON.stringify(body),
			});
			return { status: res.status, body: (await res.json()) as any };
		};
		const get = async (path: string) => (await (await app.request(path, { headers: auth })).json()) as any;
		const names = async (query: string) => (await get(`/api/media?${query}`)).docs.map((d: any) => d.filename).sort();

		const a = (await upload('a.txt', '/blog/ 2026 /')).body;
		await upload('b.txt', 'blog');
		const c = (await upload('c.txt')).body;
		expect(a).toMatchObject({ folder: 'blog/2026', tags: [] });
		expect((await upload('d.txt', '../x')).status).toBe(400);
		expect((await patch(c.id, { folder: 'blogs', tags: [' red ', 'red', '', 'blue'] })).body).toMatchObject({
			folder: 'blogs',
			tags: ['red', 'blue'],
			url: c.url,
		});
		expect((await patch(c.id, { tags: 'red' })).status).toBe(400);

		expect(await names('folder=blog')).toEqual(['b.txt']);
		expect(await names('folder=blog/')).toEqual(['a.txt', 'b.txt']);
		expect(await names('folder=')).toEqual([]);
		expect(await names('tag=red')).toEqual(['c.txt']);
		expect(await names('q=2026')).toEqual(['a.txt']);
		expect(await get('/api/media/folders')).toEqual([
			{ name: 'blog', count: 1 },
			{ name: 'blog/2026', count: 1 },
			{ name: 'blogs', count: 1 },
		]);
		expect(await get('/api/media/tags')).toEqual([
			{ name: 'blue', count: 1 },
			{ name: 'red', count: 1 },
		]);
		expect((await patch(c.id, { folder: null, tags: [] })).body).toMatchObject({ folder: null, tags: [] });
		expect(await names('folder=')).toEqual(['c.txt']);
	});

	it('adds the columns to a database from before', () => {
		dir = mkdtempSync(join(tmpdir(), 'brace-'));
		const path = join(dir, 'old.db');
		openDb(path).close();
		const old = new DatabaseSync(path);
		old.exec('ALTER TABLE media DROP COLUMN tags; ALTER TABLE media DROP COLUMN folder');
		old.close();
		db = openDb(path);
		const columns = db.prepare("SELECT name FROM pragma_table_info('media')").all() as { name: string }[];
		expect(columns.map((c) => c.name)).toEqual(expect.arrayContaining(['folder', 'tags']));
	});
});
