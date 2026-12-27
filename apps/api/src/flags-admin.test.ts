// The admin's view of the feature flags, their export, and the record of when flags were read.
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Config, defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createFlagReads, readsSetting } from './flags-admin.ts';

const day = 86_400_000;
const flags = [
	{ key: 'banner', type: 'boolean' as const, value: false, public: true, description: 'A banner' },
	{ key: 'checkout', type: 'boolean' as const, value: true, production: true },
	{ key: 'greeting', type: 'string' as const, value: 'Hello', public: true },
	{ key: 'apiToken', type: 'string' as const, value: 'x' },
];
const config = defineConfig({
	localization: { locales: ['en', 'bg'] },
	sites: [{ name: 'main' }, { name: 'shop' }],
	roles: { poster: { collections: { posts: ['create', 'update'] } } },
	collections: [{ slug: 'posts', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] }],
	flags,
});

let clock = Date.parse('2026-12-01T10:00:00Z');
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
	vi.useRealTimers();
	clock = Date.parse('2026-12-01T10:00:00Z');
});

/** An app on `db`, with its admin: the first start sets the admin up, later ones sign in. */
async function start(cfg: Config = config, db: DatabaseSync = openDb(':memory:'), signUp = true) {
	const app = await createApp({
		config: cfg,
		db,
		now: () => clock,
		webhookFetch: (async () => new Response(null)) as typeof fetch,
	});
	apps.push(app);
	const call = (method: string, path: string, body?: unknown, auth = '') =>
		app.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(auth ? { authorization: `Bearer ${auth}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const send = async (method: string, path: string, body?: unknown, auth = '') => {
		const res = await call(method, path, body, auth);
		return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
	};
	const admin = signUp
		? (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token
		: '';
	const join = async (email: string, role: string) => {
		const invite = await send('POST', '/api/users/invites', { email, role }, admin);
		return (await send('POST', `/api/auth/invite/${invite.body.token}`, { password: 'long enough' })).body
			.token as string;
	};
	const key = async (collections?: string[]) =>
		(await send('POST', '/api/keys', { name: `k${Math.random()}`, access: 'write', collections }, admin)).body
			.key as string;
	const setFlag = async (data: object, publish = true) => {
		const res = await send('POST', `/api/feature-flags${publish ? '?publish=1' : ''}`, data, admin);
		expect(res.status).toBe(201);
		return res.body.id as string;
	};
	const list = async (query = '', auth = admin) => {
		const res = await send('GET', `/api/configuration/flags${query}`, undefined, auth);
		expect(res.status).toBe(200);
		return res.body as { flags: any[]; truncated: boolean };
	};
	const byKey = (found: { flags: any[] }, name: string) => found.flags.find((flag) => flag.key === name);
	return { app, db, send, admin, join, key, setFlag, list, byKey };
}

describe('GET /api/configuration/flags', () => {
	it('lists the config flags with no entry, sorted by key, with their defaults', async () => {
		const { list, byKey } = await start();
		const found = await list();
		expect(found.truncated).toBe(false);
		expect(found.flags.map((flag) => flag.key)).toEqual(['apiToken', 'banner', 'checkout', 'greeting']);
		expect(byKey(found, 'banner')).toMatchObject({
			type: 'boolean',
			description: 'A banner',
			public: true,
			production: false,
			source: 'config',
			default: false,
			entry: null,
			effective: false,
			lastChange: null,
			lastReadAt: null,
			stale: false,
			looksSecret: false,
		});
		expect(byKey(found, 'checkout')).toMatchObject({ production: true, public: false, effective: true });
	});

	it('merges the entries: published, with draft changes, draft only, and a key the config does not have', async () => {
		const { list, byKey, setFlag, send, admin } = await start();
		const live = await setFlag({ key: 'greeting', type: 'string', value: 'Hi', enabled: true });
		await send('PATCH', `/api/feature-flags/${live}`, { value: 'Draft' }, admin);
		const draftOnly = await setFlag({ key: 'checkout', type: 'boolean', enabled: false }, false);
		const extra = await setFlag({
			key: 'beta',
			type: 'number',
			value: 7,
			enabled: true,
			description: 'Beta',
			public: true,
		});
		const found = await list();
		expect(found.flags.map((flag) => flag.key)).toEqual(['apiToken', 'banner', 'beta', 'checkout', 'greeting']);
		expect(byKey(found, 'greeting')).toMatchObject({
			source: 'both',
			default: 'Hello',
			// the live copy, not the draft
			entry: { id: live, enabled: true, value: 'Hi', published: true, hasDraftChanges: true, overrides: [] },
			effective: 'Hi',
		});
		// a draft changes nothing: the default is in force
		expect(byKey(found, 'checkout')).toMatchObject({
			source: 'both',
			default: true,
			effective: true,
			entry: { id: draftOnly, enabled: false, published: false, hasDraftChanges: false },
		});
		expect(byKey(found, 'beta')).toMatchObject({
			source: 'entry',
			type: 'number',
			default: null,
			description: 'Beta',
			public: true,
			effective: 7,
			entry: { id: extra, value: 7, published: true, hasDraftChanges: false },
		});
	});

	it('gives the effective value of the caller site, with the overrides of the default locale', async () => {
		const { list, byKey, setFlag } = await start();
		await setFlag({
			key: 'greeting',
			type: 'string',
			value: 'Hi',
			enabled: true,
			overrides: [
				{ site: 'shop', enabled: true, value: 'Hi shop' },
				{ locale: 'bg', enabled: true, value: 'Здравей' },
				{ locale: 'en', enabled: true, value: 'Hello en' },
			],
		});
		expect(byKey(await list('?site=main'), 'greeting')).toMatchObject({ effective: 'Hello en' });
		expect(byKey(await list('?site=shop'), 'greeting')).toMatchObject({
			effective: 'Hi shop',
			entry: { overrides: [expect.objectContaining({ site: 'shop' }), expect.anything(), expect.anything()] },
		});
	});

	it('takes the last change and who made it from the audit log', async () => {
		const { list, byKey, setFlag, send, admin } = await start();
		const id = await setFlag({ key: 'greeting', type: 'string', value: 'Hi', enabled: true }, false);
		let flag = byKey(await list(), 'greeting');
		expect(flag.lastChange).toMatchObject({ by: 'admin@example.com', action: 'entry.create' });
		expect(Date.parse(flag.lastChange.at)).not.toBeNaN();
		await send('POST', `/api/feature-flags/${id}/publish`, undefined, admin);
		expect(byKey(await list(), 'greeting').lastChange.action).toBe('entry.publish');
		await send('PATCH', `/api/feature-flags/${id}`, { value: 'Hey' }, admin);
		flag = byKey(await list(), 'greeting');
		expect(flag.lastChange.action).toMatch(/^entry\.(update|autosave)$/);
		await send('POST', `/api/feature-flags/${id}/unpublish`, undefined, admin);
		expect(byKey(await list(), 'greeting').lastChange.action).toBe('entry.unpublish');
		// a flag only in the config has none
		expect(byKey(await list(), 'banner').lastChange).toBeNull();
	});

	it('says when a flag looks like it holds a secret, by its key or its value', async () => {
		const { list, byKey, setFlag } = await start();
		const found = await list();
		expect(byKey(found, 'apiToken').looksSecret).toBe(true);
		expect(byKey(found, 'greeting').looksSecret).toBe(false);
		await setFlag({ key: 'note', type: 'string', value: 'sk-abcdefghijklmnopqrstuvwxyz0123', enabled: true });
		expect(byKey(await list(), 'note').looksSecret).toBe(true);
	});

	it('skips stored rows whose key is no key: constructor, __proto__, a bad type, broken JSON', async () => {
		const { db, list } = await start();
		const now = new Date().toISOString();
		let n = 0;
		const put = (data: string, published: string | null = data) =>
			db
				.prepare(
					"INSERT INTO entries (id, collection, data, published, published_at, created_at, updated_at) VALUES (?, 'feature-flags', ?, ?, ?, ?, ?)",
				)
				.run(`row${n++}`, data, published, now, now, now);
		for (const key of ['constructor', '__proto__', 'toString', 'has space', 'x'.repeat(200)])
			put(JSON.stringify({ key, type: 'string', value: 'v', enabled: true }));
		put(JSON.stringify({ key: 'oddType', type: 'banana', value: 'v', enabled: true }));
		put(JSON.stringify([1, 2]));
		put('{"key":"good","type":"string","value":"v","enabled":true}');
		const found = await list();
		expect(found.flags.map((flag) => flag.key)).toEqual(['apiToken', 'banner', 'checkout', 'good', 'greeting']);
		expect(Object.getPrototypeOf(found.flags[0])).toBe(Object.prototype);
	});

	it('caps the list at 500 flags and says so', async () => {
		const many = Array.from({ length: 500 }, (_, i) => ({ key: `f${i}`, type: 'boolean' as const, value: true }));
		const { list, db } = await start(defineConfig({ collections: config.collections, flags: many }));
		expect((await list()).truncated).toBe(false);
		const now = new Date().toISOString();
		const doc = JSON.stringify({ key: 'extra', type: 'boolean', enabled: true });
		db.prepare(
			"INSERT INTO entries (id, collection, data, published, published_at, created_at, updated_at) VALUES ('x', 'feature-flags', ?, ?, ?, ?, ?)",
		).run(doc, doc, now, now, now);
		const found = await list();
		expect(found.flags).toHaveLength(500);
		expect(found.truncated).toBe(true);
	});

	it('is for users who may read the flags collection: editors and authors yes, others no', async () => {
		const { send, admin, join, key } = await start();
		const editor = await join('editor@example.com', 'editor');
		const author = await join('author@example.com', 'author');
		const poster = await join('poster@example.com', 'poster');
		const everything = await key();
		const scoped = await key(['feature-flags']);
		for (const path of ['/api/configuration/flags', '/api/configuration/flags/export']) {
			for (const [token, status] of [
				[admin, 200],
				[editor, 200],
				[author, 200],
				[poster, 403],
				// an API key is not a user, however much it may read
				[everything, 403],
				[scoped, 403],
				['', 401],
			] as const)
				expect((await send('GET', path, undefined, token)).status, `${path} ${token.slice(0, 4)}`).toBe(status);
		}
		// an editor gets the same view
		expect((await send('GET', '/api/configuration/flags', undefined, editor)).body.flags).toHaveLength(4);
	});

	it('is not there without `flags` in the config', async () => {
		const { send, admin } = await start(defineConfig({ collections: config.collections }));
		expect((await send('GET', '/api/configuration/flags', undefined, admin)).status).toBe(404);
	});

	it('is not cached', async () => {
		const { send, admin } = await start();
		const res = await send('GET', '/api/configuration/flags', undefined, admin);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		expect(res.headers.get('cache-tag')).toBeNull();
	});
});

describe('stale flags', () => {
	it('is false until reads were recorded for 30 days, then true for a flag nobody read', async () => {
		const { list, byKey } = await start();
		clock += 29 * day;
		expect(byKey(await list(), 'banner').stale).toBe(false);
		clock += 1 * day;
		expect(byKey(await list(), 'banner').stale).toBe(true);
	});

	it('counts from the last read: a read puts it off another 30 days', async () => {
		const { app, list, byKey } = await start();
		clock += 40 * day;
		const read = await app.request('/api/flags');
		expect(read.status).toBe(200);
		let found = await list();
		expect(byKey(found, 'banner')).toMatchObject({ stale: false, lastReadAt: new Date(clock).toISOString() });
		// only what the call returned: the flags a caller without a token may not read stay unread
		expect(byKey(found, 'checkout')).toMatchObject({ stale: true, lastReadAt: null });
		clock += 29 * day;
		expect(byKey(await list(), 'banner').stale).toBe(false);
		clock += 1 * day;
		found = await list();
		expect(byKey(found, 'banner').stale).toBe(true);
		expect(byKey(found, 'banner').lastReadAt).not.toBeNull();
	});

	it('does not call a flag stale that was made less than 30 days ago, however long reads were recorded', async () => {
		const { db, list, byKey } = await start();
		clock += 60 * day;
		const at = new Date(clock - 2 * day).toISOString();
		const doc = JSON.stringify({ key: 'fresh', type: 'boolean', enabled: true });
		db.prepare(
			"INSERT INTO entries (id, collection, data, published, published_at, created_at, updated_at) VALUES ('f', 'feature-flags', ?, ?, ?, ?, ?)",
		).run(doc, doc, at, at, at);
		const found = await list();
		expect(byKey(found, 'banner').stale).toBe(true);
		expect(byKey(found, 'fresh').stale).toBe(false);
		clock += 28 * day;
		expect(byKey(await list(), 'fresh').stale).toBe(true);
	});
});

describe('the export', () => {
	it('gives the published state as a download, and leaves an audit row', async () => {
		const { app, db, setFlag, admin } = await start();
		await setFlag({
			key: 'greeting',
			type: 'string',
			value: 'Hi',
			enabled: true,
			production: true,
			overrides: [{ site: 'shop', enabled: true, value: 'Hi shop' }],
		});
		await setFlag({ key: 'drafty', type: 'string', value: 'x', enabled: true }, false);
		await setFlag({ key: 'limit', type: 'number', value: 3, enabled: false });
		const res = await app.request('/api/configuration/flags/export', { headers: { authorization: `Bearer ${admin}` } });
		expect(res.status).toBe(200);
		expect(res.headers.get('content-disposition')).toBe('attachment; filename="flags.json"');
		expect(res.headers.get('content-type')).toContain('application/json');
		const body = (await res.json()) as any;
		expect(body.exportedAt).toBe(new Date(clock).toISOString());
		expect(body.flags.map((flag: any) => flag.key)).toEqual(['apiToken', 'banner', 'checkout', 'greeting', 'limit']);
		const by = (key: string) => body.flags.find((flag: any) => flag.key === key);
		expect(by('greeting')).toEqual({
			key: 'greeting',
			type: 'string',
			value: 'Hi',
			enabled: true,
			// the config's, as the entry doesn't say
			public: true,
			production: true,
			description: null,
			overrides: [{ site: 'shop', locale: null, enabled: true, value: 'Hi shop' }],
		});
		// not in force: the entry is off, so the number has no value
		expect(by('limit')).toMatchObject({ value: null, enabled: false, overrides: [] });
		// the config's own: a boolean's default is its switch, any other is on
		expect(by('checkout')).toMatchObject({ value: true, enabled: true, production: true });
		expect(by('banner')).toMatchObject({ value: false, enabled: false, description: 'A banner' });
		expect(by('apiToken')).toMatchObject({ value: 'x', enabled: true });
		const rows = db.prepare("SELECT * FROM audit_log WHERE action = 'flags.export'").all() as any[];
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ actor: 'admin@example.com', collection: 'feature-flags' });
		expect(JSON.parse(rows[0].details)).toEqual({ count: 5 });
	});

	it('leaves no audit row when it was refused', async () => {
		const { app, db, join } = await start();
		const poster = await join('poster@example.com', 'poster');
		const res = await app.request('/api/configuration/flags/export', {
			headers: { authorization: `Bearer ${poster}` },
		});
		expect(res.status).toBe(403);
		expect(db.prepare("SELECT * FROM audit_log WHERE action = 'flags.export'").all()).toHaveLength(0);
	});
});

describe('read tracking', () => {
	const stored = (db: DatabaseSync) =>
		JSON.parse((db.prepare('SELECT value FROM settings WHERE key = ?').get(readsSetting) as any).value) as {
			since: number;
			reads: Record<string, number>;
		};

	it('records the keys GET /api/flags returned and saves them when the app closes', async () => {
		const { app, db, admin } = await start();
		expect(stored(db)).toEqual({ since: clock, reads: {} });
		clock += 1000;
		await app.request('/api/flags');
		await app.request('/api/flags?locale=nope');
		// nothing is saved yet, a minute has not gone
		expect(stored(db).reads).toEqual({});
		clock += 1000;
		await app.request('/api/flags', { headers: { authorization: `Bearer ${admin}` } });
		app.close();
		expect(stored(db).reads).toEqual({
			banner: clock,
			greeting: clock,
			apiToken: clock,
			checkout: clock,
		});
	});

	it('picks the record up again at the next start', async () => {
		const first = await start();
		const read = clock + day;
		clock = read;
		await first.app.request('/api/flags');
		first.app.close();
		clock += 40 * day;
		const second = await start(config, first.db, false);
		const admin = (
			await second.send('POST', '/api/auth/login', { email: 'admin@example.com', password: 'correct horse' })
		).body.token as string;
		const found = await second.list('', admin);
		expect(second.byKey(found, 'banner')).toMatchObject({ lastReadAt: new Date(read).toISOString(), stale: true });
		expect(second.byKey(found, 'checkout')).toMatchObject({ lastReadAt: null, stale: true });
	});

	it('saves at most once a minute while the app runs', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const { app, db } = await start();
		await app.request('/api/flags');
		await app.request('/api/flags');
		expect(stored(db).reads).toEqual({});
		await vi.advanceTimersByTimeAsync(59_000);
		expect(stored(db).reads).toEqual({});
		await vi.advanceTimersByTimeAsync(2_000);
		expect(Object.keys(stored(db).reads).sort()).toEqual(['banner', 'greeting']);
	});

	it('does not fail the read when the record cannot be saved', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { app, db } = await start();
		db.exec('DROP TABLE settings');
		const res = await app.request('/api/flags');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ flags: { banner: false, greeting: 'Hello' } });
		expect(() => app.close()).not.toThrow();
		expect(error).toHaveBeenCalled();
		error.mockRestore();
	});

	it('keeps only valid keys, and no more than 1000, forgetting the one read longest ago', () => {
		const settings = new Map<string, string>();
		let at = 0;
		const reads = createFlagReads({
			settings: { get: (key) => settings.get(key), set: (key, value) => void settings.set(key, value) },
			now: () => at,
		});
		reads.record(['constructor', '__proto__', 'has space', '']);
		expect(reads.lastRead('constructor')).toBeUndefined();
		for (let i = 0; i < 1000; i++) {
			at = i + 1;
			reads.record([`k${i}`]);
		}
		at = 5000;
		reads.record(['newest']);
		expect(reads.lastRead('newest')).toBe(5000);
		expect(reads.lastRead('k0')).toBeUndefined();
		expect(reads.lastRead('k1')).toBe(2);
		reads.close();
		const saved = JSON.parse(settings.get(readsSetting)!);
		expect(Object.keys(saved.reads)).toHaveLength(1000);
	});

	it('ignores a stored record that is not one', () => {
		for (const value of [
			'not json',
			'null',
			'[]',
			'{"since":"x"}',
			'{"since":1,"reads":{"__proto__":5,"ok":"x","fine":3}}',
		]) {
			const settings = new Map<string, string>([[readsSetting, value]]);
			const reads = createFlagReads({
				settings: { get: (key) => settings.get(key), set: (key, v) => void settings.set(key, v) },
				now: () => 100,
			});
			expect(reads.lastRead('ok')).toBeUndefined();
			expect(reads.lastRead('__proto__')).toBeUndefined();
			if (value.includes('fine')) {
				expect(reads.since()).toBe(1);
				expect(reads.lastRead('fine')).toBe(3);
			} else expect(reads.since()).toBe(100);
		}
	});
});
