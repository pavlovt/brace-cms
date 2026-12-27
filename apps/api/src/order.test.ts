import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { exportData, importData } from './transfer.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'pages',
			useAsTitle: 'title',
			orderable: true,
			tree: true,
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'slug', type: 'slug' },
			],
		},
		{ slug: 'notes', fields: [{ name: 'order', type: 'number' }] },
	],
});

let db: ReturnType<typeof openDb>;
let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown, auth = true) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as any };
};
const make = async (title: string, parent?: string) => (await send('POST', '/api/pages', { title, parent })).body;
const titles = async (query = '') =>
	(await send('GET', `/api/pages?draft=1${query}`)).body.docs.map((d: any) => d.title);

beforeEach(async () => {
	db = openDb(':memory:');
	app = await createApp({ config, db });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});

describe('manual order', () => {
	it('puts new entries last and moves them', async () => {
		const [a, b, c] = [await make('A'), await make('B'), await make('C')];
		expect(await titles()).toEqual(['A', 'B', 'C']);
		expect((await send('POST', `/api/pages/${c.id}/move`, { after: null })).status).toBe(200);
		expect(await titles()).toEqual(['C', 'A', 'B']);
		await send('POST', `/api/pages/${c.id}/move`, { after: a.id });
		expect(await titles()).toEqual(['A', 'C', 'B']);
		await send('POST', `/api/pages/${b.id}/move`, { before: a.id });
		expect(await titles()).toEqual(['B', 'A', 'C']);
		expect(await titles('&sort=-order')).toEqual(['C', 'A', 'B']);
		expect(await titles('&sort=title')).toEqual(['A', 'B', 'C']);
	});

	it('refuses unknown places, collections without an order and callers who may not edit', async () => {
		const a = await make('A');
		for (const body of [{}, { after: 'nope' }, { after: a.id }, { before: null }]) {
			expect((await send('POST', `/api/pages/${a.id}/move`, body)).status, JSON.stringify(body)).toBe(400);
		}
		expect((await send('POST', '/api/pages/nope/move', { after: null })).status).toBe(404);
		const note = (await send('POST', '/api/notes', { order: 1 })).body;
		expect((await send('POST', `/api/notes/${note.id}/move`, { after: null })).status).toBe(404);
		expect((await send('GET', '/api/notes?draft=1&sort=order')).status).toBe(200);
		expect((await send('POST', `/api/pages/${a.id}/move`, { after: null }, false)).status).toBe(401);
	});

	it('keeps the order through an export and import', async () => {
		await make('A');
		const b = await make('B');
		await send('POST', `/api/pages/${b.id}/move`, { after: null });
		const file = exportData(db, config);
		const other = openDb(':memory:');
		expect(importData(other, config, file).problems).toEqual([]);
		const rows = other.prepare(`SELECT json_extract(data, '$.title') AS title FROM entries ORDER BY sort_order`).all();
		expect(rows.map((r: any) => r.title)).toEqual(['B', 'A']);
	});
});

describe('trees', () => {
	it('adds a parent field and a path from the slugs', async () => {
		const about = await make('About');
		const team = await make('Team', about.id);
		expect(team.path).toBe('/about/team');
		expect((await send('GET', `/api/pages/${team.id}?draft=1&select=path`)).body).toEqual({
			id: team.id,
			path: '/about/team',
		});
		const roots = (await send('GET', '/api/pages?draft=1&where[parent][exists]=false')).body.docs;
		expect(roots.map((d: any) => d.title)).toEqual(['About']);
	});

	it('has no path in the published view while a parent is not published', async () => {
		const about = await make('About');
		const team = await make('Team', about.id);
		await send('POST', `/api/pages/${team.id}/publish`);
		expect((await send('GET', `/api/pages/${team.id}`, undefined, false)).body.path).toBeNull();
		await send('POST', `/api/pages/${about.id}/publish`);
		expect((await send('GET', `/api/pages/${team.id}`, undefined, false)).body.path).toBe('/about/team');
	});

	it('refuses cycles', async () => {
		const a = await make('A');
		const b = await make('B', a.id);
		const c = await make('C', b.id);
		for (const parent of [a.id, c.id]) {
			const refused = await send('PATCH', `/api/pages/${a.id}`, { parent });
			expect(refused.status).toBe(400);
			expect(Object.keys(refused.body.issues)).toEqual(['parent']);
		}
		expect((await send('GET', `/api/pages/${a.id}?draft=1`)).body.parent).toBeUndefined();
		const file = exportData(db, config);
		file.entries.find((e) => e.id === a.id)!.data.parent = c.id;
		expect(importData(openDb(':memory:'), config, file).problems.join()).toContain('inside itself');
	});

	it('checks the config', () => {
		const define = (collection: object) => () =>
			defineConfig({ collections: [{ slug: 'p', fields: [], ...collection }] });
		expect(define({ tree: true })).toThrow('needs a slug field');
		const slug = { name: 'slug', type: 'slug', from: 'name' };
		const name = { name: 'name', type: 'text' };
		expect(define({ tree: true, fields: [name, slug, { name: 'parent', type: 'text' }] })).toThrow('remove yours');
		expect(define({ orderable: true, fields: [{ name: 'order', type: 'number' }] })).toThrow('reserved');
		expect(define({ orderable: true, single: true })).toThrow('single');
		const once = defineConfig({ collections: [{ slug: 'p', tree: true, fields: [name, slug] as any }] });
		expect(defineConfig(once).collections[0].fields.map((f) => f.name)).toEqual(['name', 'slug', 'parent']);
	});
});
