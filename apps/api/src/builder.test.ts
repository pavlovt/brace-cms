import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineConfig, fromSchema } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const file = () => ({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'summary', type: 'text' },
				{ name: 'code', type: 'text' },
				{ name: 'checked', type: 'text' },
				{
					name: 'links',
					type: 'array',
					fields: [
						{ name: 'label', type: 'text' },
						{ name: 'url', type: 'url' },
					],
				},
			],
		},
		{ slug: 'notes', fields: [{ name: 'text', type: 'text' }] },
	],
});
const users = { slug: 'authors', fields: [{ name: 'name', type: 'text' as const }] };
const makeConfig = () =>
	defineConfig({
		collections: [...fromSchema(file(), { posts: { fields: { checked: { validate: () => true } } } }), users],
	});

let dir: string;
let schemaFile: string;
let db: ReturnType<typeof openDb>;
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
const current = async () => (await send('GET', '/api/builder')).body.current as string;
/** The file's collections, changed by `change`, sent to `PUT` or to the preview. */
const change = async (edit: (c: any[]) => void, renames = {}, method: 'PUT' | 'POST' = 'PUT') => {
	const collections = JSON.parse(readFileSync(schemaFile, 'utf8')).collections;
	edit(collections);
	return send(method, method === 'PUT' ? '/api/builder' : '/api/builder/preview', {
		base: await current(),
		collections,
		renames,
	});
};
const written = () => JSON.parse(readFileSync(schemaFile, 'utf8')).collections;
const stored = (id: string) =>
	JSON.parse((db.prepare('SELECT data FROM entries WHERE id = ?').get(id) as { data: string }).data);
const create = async (data: object) => (await send('POST', '/api/posts?publish=1', data)).body.id as string;

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), 'brace-builder-'));
	schemaFile = join(dir, 'cms.schema.json');
	writeFileSync(schemaFile, JSON.stringify(file()));
	db = openDb(':memory:');
	app = await createApp({ config: makeConfig(), db, schemaFile });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the content-type builder', () => {
	it('is there only with a schema file, and only for admins', async () => {
		const plain = await createApp({ config: makeConfig(), db: openDb(':memory:') });
		expect((await plain.request('/api/builder')).status).toBe(404);
		expect((await send('GET', '/api/auth/me')).body.builder).toBe(true);
		expect((await send('GET', '/api/builder', undefined, '')).status).toBe(401);
		const key = (await send('POST', '/api/keys', { name: 'k', access: 'write' })).body.key;
		expect((await send('GET', '/api/builder', undefined, key)).status).toBe(403);
		const read = (await send('GET', '/api/builder')).body;
		expect(read).toMatchObject({
			file: 'cms.schema.json',
			imported: ['posts', 'notes'],
			code: { posts: { fields: ['checked'] } },
		});
		expect(read.loaded).toBe(read.current);
	});

	it('leaves the database alone when the file can’t be written', async () => {
		const id = await create({ title: 'Kept', summary: 'still here' });
		// nothing can be written where the new file is made
		mkdirSync(`${schemaFile}.tmp`);
		const before = readFileSync(schemaFile, 'utf8');
		const saved = await change((c) => c[0].fields.splice(1, 1)).catch(() => ({ status: 500 }));
		expect(saved.status).toBeGreaterThanOrEqual(500);
		expect(readFileSync(schemaFile, 'utf8')).toBe(before);
		expect(stored(id)).toMatchObject({ summary: 'still here' });
	});

	it('writes the file, and waits for the restart before the next change', async () => {
		const saved = await change((c) => c[0].fields.push({ name: 'body', type: 'richText' }));
		expect(saved.status).toBe(200);
		expect(written()[0].fields.at(-1)).toEqual({ name: 'body', type: 'richText' });
		const read = (await send('GET', '/api/builder')).body;
		expect(read.current).toBe(saved.body.current);
		expect(read.loaded).not.toBe(read.current);
		expect((await change(() => {})).body.error).toBe('restart_pending');
		expect((await send('PUT', '/api/builder', { base: 'old', collections: [] })).body.error).toBe('conflict');
	});

	it('moves the values of a renamed field, versions included', async () => {
		const id = await create({ title: 'One', summary: 'Short' });
		const rename = (c: any[]) => (c[0].fields[1] = { name: 'intro', type: 'text' });
		const preview = await change(rename, { posts: { intro: 'summary' } }, 'POST');
		expect(preview.body).toEqual({
			renamed: [{ collection: 'posts', from: 'summary', to: 'intro', entries: 1 }],
			removed: [],
			invalid: [],
		});
		expect(stored(id).summary).toBe('Short');
		expect((await change(rename, { posts: { intro: 'summary' } })).status).toBe(200);
		expect(stored(id)).toMatchObject({ intro: 'Short' });
		expect((db.prepare('SELECT data FROM versions WHERE entry_id = ?').get(id) as { data: string }).data).toContain(
			'intro',
		);
		// kept, so that production won't start until its values are moved too
		expect(written()[0].fields[1]).toEqual({ name: 'intro', type: 'text', renamedFrom: 'summary' });

		const restarted = defineConfig({
			collections: [...fromSchema({ collections: written() }, { posts: { fields: { checked: {} } } }), users],
		});
		app = await createApp({ config: restarted, db, schemaFile });
		expect((await change((c) => c[0].fields.push({ name: 'summary', type: 'text' }))).status).toBe(200);
		expect(written()[0].fields[1]).toEqual({ name: 'intro', type: 'text' });
	});

	it('deletes the values of removed fields at any depth, after saying how many', async () => {
		const id = await create({ title: 'One', summary: 'Short', links: [{ label: 'a', url: 'https://example.com' }] });
		const remove = (c: any[]) => {
			c[0].fields = c[0].fields.filter((f: any) => f.name !== 'summary');
			c[0].fields.find((f: any) => f.name === 'links').fields.pop();
		};
		expect((await change(remove, {}, 'POST')).body.removed).toEqual([
			{ collection: 'posts', field: 'summary', entries: 1 },
			{ collection: 'posts', field: 'links.url', entries: 1 },
		]);
		expect((await change(remove)).status).toBe(200);
		const doc = stored(id);
		expect(doc.summary).toBeUndefined();
		expect(doc.links).toEqual([{ id: expect.any(String), label: 'a' }]);
	});

	it('raises the revision of the entries whose values it moved or deleted', async () => {
		const id = await create({ title: 'One', summary: 'Short' });
		const other = await create({ title: 'Two' });
		const revision = (of: string) =>
			(db.prepare('SELECT revision FROM entries WHERE id = ?').get(of) as { revision: number }).revision;
		const [was, otherWas] = [revision(id), revision(other)];
		expect((await change((c) => (c[0].fields = c[0].fields.filter((f: any) => f.name !== 'summary')))).status).toBe(
			200,
		);
		expect([revision(id), revision(other)]).toEqual([was + 1, otherWas]);
	});

	it('counts the entries that would no longer be valid', async () => {
		await create({ title: 'One', summary: 'Short' });
		const result = await change((c) => (c[0].fields[1] = { name: 'summary', type: 'number' }), {}, 'POST');
		expect(result.body.invalid).toEqual([{ collection: 'posts', entries: 1 }]);
	});

	it('takes a money field with its options, and refuses a bad one', async () => {
		const refused = async (field: object) =>
			(await change((c) => c[0].fields.push({ name: 'p2', type: 'money', ...field }))).body;
		for (const field of [
			{ currency: 'eur' },
			{ min: 1.5 },
			{ min: 9, max: 1 },
			{ localized: true },
			{ unique: true },
		]) {
			expect((await refused(field)).error, JSON.stringify(field)).toBe('invalid');
		}
		const price = { name: 'price', type: 'money', currency: 'EUR', min: 0, max: 100000 };
		expect((await change((c) => c[0].fields.push(price))).status).toBe(200);
		expect(written()[0].fields.at(-1)).toEqual(price);
	});

	it('writes nothing when the database would refuse the change', async () => {
		await create({ title: 'Same' });
		await create({ title: 'Same' });
		const before = readFileSync(schemaFile, 'utf8');
		const result = await change((c) => (c[0].fields[0].unique = true));
		expect(result.status).toBe(400);
		expect(readFileSync(schemaFile, 'utf8')).toBe(before);
	});

	it('refuses code, a broken model, and losing code or entries', async () => {
		const refused = async (edit: (c: any[]) => void) => (await change(edit)).body.error;
		expect(await refused((c) => (c[0].hooks = {}))).toBe('invalid');
		expect(await refused((c) => (c[0].fields[0].type = 'nope'))).toBe('invalid');
		expect(await refused((c) => c[0].fields.push({ name: 'x', type: 'relation', to: 'nope' }))).toBe('invalid');
		expect(await refused((c) => c.push({ slug: 'authors', fields: [] }))).toBe('invalid');
		expect(await refused((c) => (c[0].fields = c[0].fields.filter((f: any) => f.name !== 'checked')))).toBe('has_code');
		await send('POST', '/api/notes', { text: 'x' });
		expect(await refused((c) => c.pop())).toBe('has_entries');
		// a collection written in TypeScript can still be pointed at
		expect((await change((c) => c[0].fields.push({ name: 'by', type: 'relation', to: 'authors' }))).status).toBe(200);
	});
});
