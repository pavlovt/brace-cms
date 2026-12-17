import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { importData } from './transfer.ts';

/** Set by `gate()`: the next rule that sees a note "wait" stops there until the test lets it go. */
let hold: { reached: () => void; done: Promise<void> } | null = null;
const gated = async ({ data, doc }: { data?: Record<string, unknown>; doc?: Record<string, unknown> }) => {
	const h = hold;
	if (h && (data ?? doc)?.note === 'wait') {
		hold = null;
		h.reached();
		await h.done;
	}
	return true;
};
/** Holds the next request whose rule sees a note "wait": `at` when it is there, `release` lets it go on. */
const gate = () => {
	let reached!: () => void;
	let release!: () => void;
	const at = new Promise<void>((resolve) => (reached = resolve));
	const done = new Promise<void>((resolve) => (release = resolve));
	hold = { reached, done };
	return { at, release };
};

const config = defineConfig({
	collections: [
		{ slug: 'authors', fields: [{ name: 'name', type: 'text' }] },
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { create: gated, update: gated, publish: gated },
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'slug', type: 'slug' },
				{ name: 'body', type: 'text' },
				{ name: 'note', type: 'text' },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
	],
});

let app: ReturnType<typeof createApp>;
let db: DatabaseSync;
let token: string;
let sent: string[];

const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	return { status: res.status, etag: res.headers.get('etag'), body: (text ? JSON.parse(text) : null) as any };
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const start = async (database = openDb(':memory:')) => {
	db = database;
	sent = [];
	const webhookFetch = (async (_url: string, init: RequestInit) => {
		sent.push(JSON.parse(String(init.body)).event);
		return new Response(null, { status: 200 });
	}) as unknown as typeof fetch;
	app = createApp({ config, db, webhookFetch });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
};
const post = async (data: Record<string, unknown>) => {
	const res = await send('POST', '/api/posts', data);
	expect(res.status, JSON.stringify(res.body)).toBe(201);
	return res.body.id as string;
};
const draftOf = async (id: string) => (await send('GET', `/api/posts/${id}?draft=1`)).body;

beforeEach(() => {
	hold = null;
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('the rows that follow a change', () => {
	it('are written with it, so a version that fails leaves the draft as it was', async () => {
		await start();
		const id = await post({ title: 'a' });
		db.exec(`CREATE TEMP TRIGGER r BEFORE INSERT ON versions BEGIN SELECT RAISE(ABORT, 'no'); END`);
		expect((await send('PATCH', `/api/posts/${id}`, { title: 'b' })).status).toBe(500);
		db.exec('DROP TRIGGER r');
		expect((await draftOf(id)).title).toBe('a');
	});

	it('send webhooks only for changes that stay', async () => {
		await start();
		await send('POST', '/api/webhooks', { name: 'Site', url: 'https://example.com/hook', events: ['entry.publish'] });
		const id = await post({ title: 'a' });
		db.exec(`CREATE TEMP TRIGGER r BEFORE INSERT ON webhook_deliveries BEGIN SELECT RAISE(ABORT, 'no'); END`);
		expect((await send('POST', `/api/posts/${id}/publish`)).status).toBe(500);
		db.exec('DROP TRIGGER r');
		expect((await draftOf(id)).status).toBe('draft');

		// a release whose second entry fails sends nothing for the first, whose delivery was rolled back
		const ids = [await post({ title: 'b' }), await post({ title: 'c' })];
		const release = (await send('POST', '/api/releases', { name: 'R' })).body.id;
		for (const item of ids) await send('POST', `/api/releases/${release}/items`, { collection: 'posts', id: item, action: 'publish' });
		db.exec(`CREATE TEMP TRIGGER r BEFORE INSERT ON versions WHEN NEW.entry_id = '${ids[1]}' AND NEW.kind = 'publish' BEGIN SELECT RAISE(ABORT, 'no'); END`);
		expect((await send('POST', `/api/releases/${release}/publish`)).status).toBe(500);
		db.exec('DROP TRIGGER r');
		expect((await draftOf(ids[0])).status).toBe('draft');
		await wait(20);
		expect(sent).toEqual([]);
	});
});

describe('the revision', () => {
	it('is added to the entries and the trash of an older database', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const path = join(dir, 'old.db');
		try {
			const old = new DatabaseSync(path);
			old.exec(`
				CREATE TABLE entries (
					id TEXT PRIMARY KEY, collection TEXT NOT NULL, data TEXT NOT NULL,
					created_at TEXT NOT NULL, updated_at TEXT NOT NULL
				);
				INSERT INTO entries VALUES ('p1', 'posts', '{"title":"Old"}', '2026-01-01', '2026-01-02');
				CREATE TABLE trash (
					id TEXT PRIMARY KEY, collection TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL, published TEXT, published_at TEXT, created_by TEXT, stage TEXT,
					locale_changes TEXT, site TEXT, sort_order INTEGER, deleted_at TEXT NOT NULL, deleted_by TEXT
				);
				INSERT INTO trash (id, collection, data, created_at, updated_at, deleted_at) VALUES ('p2', 'posts', '{}', '2026-01-01', '2026-01-02', '2026-01-03');
			`);
			old.close();
			const opened = openDb(path);
			expect(opened.prepare('SELECT revision FROM entries').all()).toEqual([{ revision: 1 }]);
			expect(opened.prepare('SELECT revision FROM trash').all()).toEqual([{ revision: 1 }]);
			opened.close();
			// opening it again changes nothing
			openDb(path).close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('changes the tag with each write of the draft, even in the same millisecond', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		await start();
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const e1 = (await send('GET', `${path}?draft=1`)).etag!;
		const first = await send('PATCH', path, { title: 'one' }, { 'if-match': e1 });
		expect(first.status).toBe(200);
		expect(first.etag).not.toBe(e1);
		const second = await send('PATCH', path, { title: 'two' }, { 'if-match': e1 });
		expect([second.status, second.body.error]).toEqual([412, 'stale']);
		expect((await draftOf(id)).title).toBe('one');
	});

	it('rises when an entry comes back from the trash', async () => {
		await start();
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const e1 = (await send('GET', `${path}?draft=1`)).etag!;
		expect((await send('DELETE', path)).status).toBe(204);
		expect((await send('POST', `/api/trash/posts/${id}/restore`)).status).toBe(200);
		expect((await send('GET', `${path}?draft=1`)).etag).not.toBe(e1);
		expect((await send('PATCH', path, { title: 'x' }, { 'if-match': e1 })).status).toBe(412);
	});

	it('rises when an import writes the entry again', async () => {
		const database = openDb(':memory:');
		const file = {
			format: 'brace-cms',
			version: 1,
			entries: [{ collection: 'posts', id: 'p1', data: { title: 'Imported' }, updatedAt: '2026-01-02T00:00:00.000Z' }],
		};
		expect(importData(database, config, file).problems).toEqual([]);
		await start(database);
		const e1 = (await send('GET', '/api/posts/p1?draft=1')).etag!;
		expect(importData(database, config, file)).toMatchObject({ updated: 1, problems: [] });
		expect((await send('GET', '/api/posts/p1?draft=1')).etag).not.toBe(e1);
		expect((await send('PATCH', '/api/posts/p1', { title: 'x' }, { 'if-match': e1 })).status).toBe(412);
	});

	it('accepts the updatedAt tag of earlier versions until the draft is written again', async () => {
		await start();
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const legacy = `"${(await draftOf(id)).updatedAt}"`;
		await wait(5);
		expect((await send('PATCH', path, { title: 'one' }, { 'if-match': legacy })).status).toBe(200);
		expect((await send('PATCH', path, { title: 'two' }, { 'if-match': legacy })).status).toBe(412);
	});

	it('stays when the entry is published on schedule', async () => {
		await start();
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const e1 = (await send('GET', `${path}?draft=1`)).etag!;
		const at = new Date(Date.now() + 100).toISOString();
		expect((await send('POST', `${path}/schedule`, { action: 'publish', at })).status).toBe(201);
		await wait(350);
		expect((await draftOf(id)).status).toBe('published');
		expect((await send('PATCH', path, { title: 'one' }, { 'if-match': e1 })).status).toBe(200);
	});
});

describe('a write whose entry changed while its checks ran', () => {
	it('is refused with a conflict, and the other write stays', async () => {
		await start();
		const id = await post({ title: 't0' });
		const { at, release } = gate();
		const a = send('PATCH', `/api/posts/${id}`, { title: 'A', note: 'wait' });
		await at;
		expect((await send('PATCH', `/api/posts/${id}`, { body: 'B' })).status).toBe(200);
		release();
		const res = await a;
		expect([res.status, res.body.error]).toEqual([409, 'conflict']);
		expect(await draftOf(id)).toMatchObject({ title: 't0', body: 'B' });
	});

	it('is refused as stale when it sent an If-Match', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		await start();
		const id = await post({ title: 't0' });
		const e0 = (await send('GET', `/api/posts/${id}?draft=1`)).etag!;
		const { at, release } = gate();
		const a = send('PATCH', `/api/posts/${id}`, { title: 'A', note: 'wait' }, { 'if-match': e0 });
		await at;
		expect((await send('PATCH', `/api/posts/${id}`, { body: 'B' })).status).toBe(200);
		release();
		const res = await a;
		expect([res.status, res.body.error]).toEqual([412, 'stale']);
		expect(await draftOf(id)).toMatchObject({ title: 't0', body: 'B' });
	});

	it('is refused for that entry in a bulk change', async () => {
		await start();
		const id = await post({ title: 't0' });
		const { at, release } = gate();
		const a = send('POST', '/api/posts/bulk', { ids: [id], action: 'set', data: { note: 'wait' } });
		await at;
		expect((await send('PATCH', `/api/posts/${id}`, { body: 'B' })).status).toBe(200);
		release();
		const res = await a;
		expect(res.body.results[0]).toMatchObject({ ok: false, status: 409, error: 'conflict' });
		expect(await draftOf(id)).toMatchObject({ title: 't0', body: 'B' });
	});

	it('stops a release, which stays open, rather than publish a draft nobody checked', async () => {
		await start();
		// the note is there before the gate, so only the release's publish rule waits
		const id = await post({ title: 't0', note: 'wait' });
		const release = (await send('POST', '/api/releases', { name: 'R' })).body.id;
		await send('POST', `/api/releases/${release}/items`, { collection: 'posts', id, action: 'publish' });
		const { at, release: go } = gate();
		const a = send('POST', `/api/releases/${release}/publish`);
		await at;
		expect((await send('PATCH', `/api/posts/${id}`, { title: 't1' })).status).toBe(200);
		go();
		const res = await a;
		expect([res.status, res.body.error]).toEqual([409, 'conflict']);
		expect((await send('GET', `/api/releases/${release}`)).body.status).toBe('open');
		expect((await draftOf(id)).status).toBe('draft');
	});

	it('gets a free slug when another entry took the one it was given', async () => {
		await start();
		const { at, release } = gate();
		const a = send('POST', '/api/posts', { title: 'Hello', note: 'wait' });
		await at;
		const b = await send('POST', '/api/posts', { title: 'Hello' });
		expect([b.status, b.body.slug]).toEqual([201, 'hello']);
		release();
		const res = await a;
		expect([res.status, res.body.slug]).toEqual([201, 'hello-2']);
	});

	it('is refused when an entry it points to was deleted meanwhile', async () => {
		await start();
		const author = (await send('POST', '/api/authors', { name: 'X' })).body.id;
		const id = await post({ title: 't0' });
		const { at, release } = gate();
		const a = send('PATCH', `/api/posts/${id}`, { author, note: 'wait' });
		await at;
		expect((await send('DELETE', `/api/authors/${author}`)).status).toBe(204);
		release();
		const res = await a;
		expect([res.status, res.body.error, Object.keys(res.body.issues ?? {})]).toEqual([400, 'invalid', ['author']]);
		expect((await draftOf(id)).author).toBeUndefined();
	});
});
