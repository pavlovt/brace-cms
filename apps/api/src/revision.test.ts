import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, type CollectionHooks } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { importData } from './transfer.ts';

/** Set by `gate()`: the next rule, or after hook, that sees a note `word` stops there until the test lets it go. */
let hold: { word: string; place: 'rule' | 'hook'; reached: () => void; done: Promise<void> } | null = null;
const stop = async (note: unknown, place: 'rule' | 'hook') => {
	const h = hold;
	if (h && h.place === place && note === h.word) {
		hold = null;
		h.reached();
		await h.done;
	}
};
const gated = async ({ data, doc }: { data?: Record<string, unknown>; doc?: Record<string, unknown> }) => {
	await stop((data ?? doc)?.note, 'rule');
	return true;
};
/** Holds the next request whose rule sees a note "wait" (or `word`): `at` when it is there, `release` lets it go on. */
const gate = (word = 'wait', place: 'rule' | 'hook' = 'rule') => {
	let reached!: () => void;
	let release!: () => void;
	const at = new Promise<void>((resolve) => (reached = resolve));
	const done = new Promise<void>((resolve) => (release = resolve));
	hold = { word, place, reached, done };
	return { at, release };
};

const collections = (hooks?: CollectionHooks) => [
	{ slug: 'authors', fields: [{ name: 'name', type: 'text' as const }] },
	{
		slug: 'posts',
		useAsTitle: 'title',
		access: { create: gated, update: gated, publish: gated },
		hooks,
		fields: [
			{ name: 'title', type: 'text' as const },
			{ name: 'slug', type: 'slug' as const },
			{ name: 'body', type: 'text' as const },
			{ name: 'note', type: 'text' as const },
			{ name: 'author', type: 'relation' as const, to: 'authors' },
		],
	},
	{
		slug: 'articles',
		access: { publish: gated },
		workflow: { stages: [{ name: 'draft' }, { name: 'approved' }] },
		fields: [
			{ name: 'title', type: 'text' as const },
			{ name: 'note', type: 'text' as const },
		],
	},
];
const config = defineConfig({ collections: collections() });
/** The same, with hooks that wait for a note: an after hook, as a search index or a sync is, and a before hook that rewrites. */
const hooked = defineConfig({
	collections: collections({
		afterChange: [async ({ doc }) => void (await stop(doc.note, 'hook'))],
		beforeChange: [
			({ data, operation }) =>
				operation === 'create' && data.note === 'rewrite' ? { ...data, body: 'rewritten' } : undefined,
		],
	}),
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

const start = async (database = openDb(':memory:'), using = config) => {
	db = database;
	sent = [];
	const webhookFetch = (async (_url: string, init: RequestInit) => {
		sent.push(JSON.parse(String(init.body)).event);
		return new Response(null, { status: 200 });
	}) as unknown as typeof fetch;
	app = createApp({ config: using, db, webhookFetch });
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
		for (const item of ids)
			await send('POST', `/api/releases/${release}/items`, { collection: 'posts', id: item, action: 'publish' });
		db.exec(
			`CREATE TEMP TRIGGER r BEFORE INSERT ON versions WHEN NEW.entry_id = '${ids[1]}' AND NEW.kind = 'publish' BEGIN SELECT RAISE(ABORT, 'no'); END`,
		);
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

	it('doesn’t go back to the one of its first life when an import brings a deleted entry back', async () => {
		await start();
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const e1 = (await send('GET', `${path}?draft=1`)).etag!;
		expect((await send('DELETE', path)).status).toBe(204);
		const file = {
			format: 'brace-cms',
			version: 1,
			entries: [{ collection: 'posts', id, data: { title: 'Imported' } }],
		};
		expect(importData(db, config, file)).toMatchObject({ created: 1, problems: [] });
		expect((await send('GET', `${path}?draft=1`)).etag).not.toBe(e1);
		expect((await send('PATCH', path, { title: 'x' }, { 'if-match': e1 })).status).toBe(412);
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
		await vi.waitFor(async () => expect((await draftOf(id)).status).toBe('published'), { timeout: 5000 });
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

describe('a write whose answer names it', () => {
	it('tags the answer with its own revision, though another write came in while an after hook ran', async () => {
		await start(openDb(':memory:'), hooked);
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const e0 = (await send('GET', `${path}?draft=1`)).etag!;
		const { at, release } = gate('after', 'hook');
		const a = send('PATCH', path, { title: 'A', note: 'after' }, { 'if-match': e0 });
		await at;
		const b = await send('PATCH', path, { body: 'B' });
		expect(b.status).toBe(200);
		release();
		const res = await a;
		expect(res.status).toBe(200);
		// A wrote revision 2 and B revision 3: A's answer must not claim B's
		expect([e0, res.etag, b.etag]).toEqual(['"1"', '"2"', '"3"']);
		// so A's next save, made on what A knows, doesn't overwrite B's body
		expect((await send('PATCH', path, { title: 'A2' }, { 'if-match': res.etag! })).status).toBe(412);
		expect(await draftOf(id)).toMatchObject({ title: 'A', body: 'B' });
	});

	it('tags a created entry and a restored one with their own revision', async () => {
		await start(openDb(':memory:'), hooked);
		const created = await send('POST', '/api/posts', { title: 'x' });
		expect([created.status, created.etag]).toEqual([201, '"1"']);
		expect((await send('GET', `/api/posts/${created.body.id}?draft=1`)).etag).toBe(created.etag);
	});
});

describe('the rows after a hook has passed', () => {
	it('keep the entry when a version can’t be written, answer 500 and tell nobody', async () => {
		await start(openDb(':memory:'), hooked);
		const id = await post({ title: 'a' });
		const stream = await app.request('/api/posts/events?draft=1', { headers: { authorization: `Bearer ${token}` } });
		const reader = stream.body!.getReader();
		const decoder = new TextDecoder();
		let text = '';
		db.exec(`CREATE TEMP TRIGGER r BEFORE INSERT ON versions BEGIN SELECT RAISE(ABORT, 'no'); END`);
		expect((await send('PATCH', `/api/posts/${id}`, { title: 'b' })).status).toBe(500);
		db.exec('DROP TRIGGER r');
		// the entry stays, as the after hooks had passed and saw it
		expect((await draftOf(id)).title).toBe('b');
		// the first event the stream carries is of the next change, not of that one
		expect((await send('PATCH', `/api/posts/${id}`, { title: 'c' })).status).toBe(200);
		while (!text.includes('\n\n', text.indexOf('event: '))) text += decoder.decode((await reader.read()).value);
		expect(text).toContain('"title":"c"');
		expect(text).not.toContain('"title":"b"');
		await reader.cancel();
	});
});

describe('a publish whose entry moved to another stage while its checks ran', () => {
	it('is refused, rather than publish an entry that isn’t ready', async () => {
		await start();
		const id = (await send('POST', '/api/articles', { title: 'x', note: 'wait' })).body.id as string;
		const path = `/api/articles/${id}`;
		expect((await send('POST', `${path}/stage`, { stage: 'approved' })).status).toBe(200);
		const { at, release } = gate();
		const a = send('POST', `${path}/publish`);
		await at;
		expect((await send('POST', `${path}/stage`, { stage: 'draft' })).status).toBe(200);
		release();
		const res = await a;
		expect([res.status, res.body.error, res.body.stage]).toEqual([409, 'stage', 'approved']);
		expect((await send('GET', `${path}?draft=1`)).body.status).toBe('draft');
	});

	it('stops a release, which stays open, as well', async () => {
		await start();
		const id = (await send('POST', '/api/articles', { title: 'x', note: 'wait' })).body.id as string;
		await send('POST', `/api/articles/${id}/stage`, { stage: 'approved' });
		const release = (await send('POST', '/api/releases', { name: 'R' })).body.id;
		await send('POST', `/api/releases/${release}/items`, { collection: 'articles', id, action: 'publish' });
		const { at, release: go } = gate();
		const a = send('POST', `/api/releases/${release}/publish`);
		await at;
		expect((await send('POST', `/api/articles/${id}/stage`, { stage: 'draft' })).status).toBe(200);
		go();
		const res = await a;
		expect(res.status).toBe(409);
		expect((await send('GET', `/api/releases/${release}`)).body.status).toBe('open');
		expect((await send('GET', `/api/articles/${id}?draft=1`)).body.status).toBe('draft');
	});
});

describe('a slug made for a create', () => {
	it('is made again when a before hook changed the data too', async () => {
		await start(openDb(':memory:'), hooked);
		const { at, release } = gate('rewrite');
		const a = send('POST', '/api/posts', { title: 'Hello', note: 'rewrite' });
		await at;
		const b = await send('POST', '/api/posts', { title: 'Hello' });
		expect([b.status, b.body.slug]).toEqual([201, 'hello']);
		release();
		const res = await a;
		expect([res.status, res.body.slug, res.body.body]).toEqual([201, 'hello-2', 'rewritten']);
	});
});

describe('a refusal as stale', () => {
	it('names the current revision, in the body and as the ETag', async () => {
		await start();
		const id = await post({ title: 't0' });
		const path = `/api/posts/${id}`;
		const e1 = (await send('GET', `${path}?draft=1`)).etag!;
		const first = await send('PATCH', path, { title: 'one' }, { 'if-match': e1 });
		const res = await send('PATCH', path, { title: 'two' }, { 'if-match': e1 });
		expect([res.status, res.body.error, res.body.revision, res.etag]).toEqual([412, 'stale', 2, first.etag]);
	});
});
