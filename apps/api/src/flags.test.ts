// Feature flags: GET /api/flags, the feature-flags system collection's roles, releases, the builder and purges.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Config, defineConfig, fromSchema } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const flags = [
	{ key: 'banner', type: 'boolean' as const, value: false, public: true },
	{ key: 'checkout', type: 'boolean' as const, value: true },
	{ key: 'greeting', type: 'string' as const, value: 'Hello', public: true },
	{ key: 'limit', type: 'number' as const, value: 10, public: true },
];
const config = defineConfig({
	localization: { locales: ['en', 'bg'] },
	sites: [{ name: 'main' }, { name: 'shop' }],
	roles: {
		flagger: { collections: { 'feature-flags': ['create', 'update', 'publish', 'delete'] } },
		poster: { collections: { posts: ['create', 'update', 'publish', 'delete'] } },
	},
	collections: [{ slug: 'posts', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] }],
	flags,
	cache: { purge: { provider: 'url', url: 'http://localhost:9/purge' } },
});

let app: Awaited<ReturnType<typeof createApp>>;
let db: DatabaseSync;
let admin: string;
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

const start = async (cfg: Config = config, schemaFile?: string) => {
	db = openDb(':memory:');
	app = await createApp({
		config: cfg,
		db,
		schemaFile,
		webhookFetch: (async () => new Response(null)) as typeof fetch,
	});
	apps.push(app);
	admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }, '')).body
		.token;
};
beforeEach(() => start());

const call = (method: string, path: string, body?: unknown, auth = admin) =>
	app.request(path, {
		method,
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(auth ? { authorization: `Bearer ${auth}` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const send = async (method: string, path: string, body?: unknown, auth = admin) => {
	const res = await call(method, path, body, auth);
	return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};
/** The flags a caller gets. */
const read = async (query = '', auth = '') => {
	const res = await send('GET', `/api/flags${query}`, undefined, auth);
	expect(res.status).toBe(200);
	return res.body.flags as Record<string, unknown>;
};
const setFlag = async (data: object, publish = true) => {
	const res = await send('POST', `/api/feature-flags${publish ? '?publish=1' : ''}`, data);
	expect(res.status).toBe(201);
	return res.body.id as string;
};
/** Invites someone with a role and returns their session token. */
const joinAs = async (email: string, role: string) => {
	const invite = await send('POST', '/api/users/invites', { email, role });
	expect(invite.status).toBe(201);
	const res = await send('POST', `/api/auth/invite/${invite.body.token}`, { password: 'long enough' }, '');
	expect(res.status).toBe(201);
	return res.body.token as string;
};
const keyWith = async (access: 'read' | 'write', collections?: string[]) =>
	(await send('POST', '/api/keys', { name: `k${Math.random()}`, access, collections })).body.key as string;
/** Puts a published flag row straight into the database, as data the API never checked. */
const insertRow = (id: string, doc: unknown) => {
	const now = new Date().toISOString();
	const json = JSON.stringify(doc);
	db.prepare(
		"INSERT INTO entries (id, collection, data, published, published_at, created_at, updated_at) VALUES (?, 'feature-flags', ?, ?, ?, ?, ?)",
	).run(id, json, json, now, now, now);
};
/** The tags of each purge queued so far. */
const purges = () =>
	(
		db.prepare("SELECT payload FROM webhook_deliveries WHERE event = 'cache.purge' ORDER BY id").all() as {
			payload: string;
		}[]
	).map((row) => JSON.parse(row.payload).tags as string[]);
const purgedBy = async (act: () => Promise<unknown>) => {
	const before = purges().length;
	await act();
	return purges().slice(before).flat();
};

describe('GET /api/flags', () => {
	it('gives the config defaults, the public ones to a caller without a token', async () => {
		expect(await read()).toEqual({ banner: false, greeting: 'Hello', limit: 10 });
		expect(await read('', admin)).toEqual({ banner: false, checkout: true, greeting: 'Hello', limit: 10 });
	});

	it('puts a published entry over the default, and overrides over the entry: site and locale, site, locale', async () => {
		await setFlag({ key: 'banner', type: 'boolean', enabled: true, overrides: [{ site: 'shop', enabled: false }] });
		await setFlag({
			key: 'greeting',
			type: 'string',
			value: 'Hi',
			enabled: true,
			overrides: [
				{ locale: 'bg', enabled: true, value: 'Здравей' },
				{ site: 'shop', enabled: true, value: 'Hi shop' },
				{ site: 'shop', locale: 'bg', enabled: true, value: 'Здравей shop' },
				// not in force: the next layer decides
				{ site: 'main', locale: 'bg', enabled: false, value: 'off' },
			],
		});
		expect(await read('?site=main')).toMatchObject({ banner: true, greeting: 'Hi' });
		expect(await read('?site=main&locale=bg')).toMatchObject({ greeting: 'Здравей' });
		expect(await read('?site=shop')).toMatchObject({ banner: false, greeting: 'Hi shop' });
		expect(await read('?site=shop&locale=bg')).toMatchObject({ greeting: 'Здравей shop' });
	});

	it('uses the default while a string, number or JSON entry is not enabled', async () => {
		const id = await setFlag({ key: 'limit', type: 'number', value: 50, enabled: false });
		expect((await read()).limit).toBe(10);
		await send('PATCH', `/api/feature-flags/${id}?publish=1`, { enabled: true });
		expect((await read()).limit).toBe(50);
	});

	it('lets a boolean entry switch off a flag whose default is on', async () => {
		await setFlag({ key: 'checkout', type: 'boolean', enabled: false });
		expect((await read('', admin)).checkout).toBe(false);
	});

	it('never counts a draft', async () => {
		await setFlag({ key: 'greeting', type: 'string', value: 'Draft only', enabled: true }, false);
		expect((await read()).greeting).toBe('Hello');
		const id = await setFlag({ key: 'limit', type: 'number', value: 20, enabled: true });
		expect((await read()).limit).toBe(20);
		expect((await send('PATCH', `/api/feature-flags/${id}`, { value: 30 })).status).toBe(200);
		expect((await read()).limit).toBe(20);
		expect((await send('POST', `/api/feature-flags/${id}/unpublish`)).status).toBe(200);
		expect((await read()).limit).toBe(10);
	});

	it('serves a flag that is only in the collection, public only when its entry says so', async () => {
		await setFlag({ key: 'beta', type: 'json', value: { sections: ['a'] }, enabled: true, public: true });
		await setFlag({ key: 'hidden', type: 'string', value: 'not yet', enabled: true });
		expect(await read()).toMatchObject({ beta: { sections: ['a'] } });
		expect(await read()).not.toHaveProperty('hidden');
		expect(await read('', admin)).toMatchObject({ hidden: 'not yet' });
		// the entry's `public` decides over the config's
		await setFlag({ key: 'checkout', type: 'boolean', enabled: true, public: true });
		expect(await read()).toMatchObject({ checkout: true });
	});

	it('shows the rest only to callers who may read the flags collection', async () => {
		const all = { banner: false, checkout: true, greeting: 'Hello', limit: 10 };
		const { checkout, ...open } = all;
		expect(await read('', await keyWith('read'))).toEqual(all);
		expect(await read('', await keyWith('read', ['feature-flags']))).toEqual(all);
		expect(await read('', await keyWith('read', ['posts']))).toEqual(open);
		expect(await read('', await joinAs('ed@example.com', 'editor'))).toEqual(all);
		expect(await read('', await joinAs('au@example.com', 'author'))).toEqual(all);
		expect(await read('', await joinAs('fl@example.com', 'flagger'))).toEqual(all);
		expect(await read('', await joinAs('po@example.com', 'poster'))).toEqual(open);
	});

	it('is cached by a CDN for anonymous callers only, with the flags tag', async () => {
		const open = await call('GET', '/api/flags', undefined, '');
		expect(open.headers.get('cache-control')).toBe('public, max-age=10');
		expect(open.headers.get('cache-tag')).toBe('flags,brace');
		expect(open.headers.get('surrogate-key')).toBe('flags brace');
		expect(open.headers.get('vary')).toContain('Authorization');
		const signed = await call('GET', '/api/flags');
		expect(signed.headers.get('cache-control')).toBe('private, no-cache');
		expect(signed.headers.get('cache-tag')).toBeNull();
		expect(signed.headers.get('etag')).toBeNull();
	});

	it('checks the site and the locale', async () => {
		expect((await send('GET', '/api/flags?site=nowhere', undefined, '')).status).toBe(400);
		const bad = await send('GET', '/api/flags?locale=de', undefined, '');
		expect(bad.status).toBe(400);
		expect(bad.body.issues.locale).toBeDefined();
		expect((await send('GET', '/api/flags?locale=all', undefined, '')).status).toBe(400);
	});

	it('skips stored keys that a plain object would confuse, and values that do not fit the type', async () => {
		for (const [i, key] of [
			'constructor',
			'__proto__',
			'toString',
			'hasOwnProperty',
			'bad key',
			'x'.repeat(101),
		].entries())
			insertRow(`p${i}`, { key, type: 'string', value: 'polluted', enabled: true, public: true });
		insertRow('q1', { key: 'limit', type: 'number', value: 'many', enabled: true, public: true });
		insertRow('q2', { key: 'banner', type: 'boolean', enabled: 'yes', public: true });
		insertRow('q3', { key: 'stored', type: 'string', value: 'kept', enabled: true, public: true });
		insertRow('q4', { key: 'odd', type: 'function', value: 'x', enabled: true, public: true });
		insertRow('q5', [1, 2]);
		insertRow('q6', {
			key: 'greeting',
			type: 'string',
			value: 7,
			enabled: true,
			overrides: [{ locale: 'bg', enabled: true, value: 8 }, null, 'x'],
		});
		const res = await call('GET', '/api/flags?locale=bg', undefined, '');
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).not.toContain('polluted');
		const body = JSON.parse(text) as { flags: Record<string, unknown> };
		expect(Object.getPrototypeOf(body.flags)).toBe(Object.prototype);
		expect(body.flags).toEqual({ banner: false, greeting: 'Hello', limit: 10, stored: 'kept' });
	});

	it('is not there without flags in the config, so a collection may be called flags', async () => {
		await start(
			defineConfig({
				collections: [{ slug: 'flags', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] }],
			}),
		);
		const res = await send('GET', '/api/flags', undefined, '');
		expect(res.status).toBe(200);
		expect(res.body).toHaveProperty('docs');
		expect((await send('GET', '/api/feature-flags')).status).toBe(404);
	});

	it('is in the OpenAPI document', async () => {
		const spec = (await send('GET', '/api/openapi.json', undefined, '')).body;
		expect(spec.paths['/api/flags'].get.operationId).toBe('flags');
		expect(spec.paths).not.toHaveProperty('/api/feature-flags');
		expect((await send('GET', '/api/openapi.json')).body.paths).toHaveProperty('/api/feature-flags');
	});
});

describe('the feature-flags collection', () => {
	it('is written only by admins, roles that list it and keys that list it; editors and authors read it', async () => {
		const id = await setFlag({ key: 'banner', type: 'boolean', enabled: true });
		const flag = { key: 'other', type: 'boolean', enabled: true };
		for (const role of ['editor', 'author']) {
			const token = await joinAs(`${role}@example.com`, role);
			expect((await send('GET', `/api/feature-flags/${id}?draft=1`, undefined, token)).status).toBe(200);
			expect((await send('POST', '/api/feature-flags', flag, token)).status).toBe(403);
			expect((await send('PATCH', `/api/feature-flags/${id}`, { enabled: false }, token)).status).toBe(403);
			expect((await send('POST', `/api/feature-flags/${id}/unpublish`, undefined, token)).status).toBe(403);
			expect((await send('DELETE', `/api/feature-flags/${id}`, undefined, token)).status).toBe(403);
			// what they may do elsewhere stays
			expect((await send('POST', '/api/posts', { title: 'mine' }, token)).status).toBe(201);
		}
		const flagger = await joinAs('fl@example.com', 'flagger');
		expect((await send('POST', '/api/feature-flags?publish=1', flag, flagger)).status).toBe(201);
		expect((await send('PATCH', `/api/feature-flags/${id}?publish=1`, { enabled: false }, flagger)).status).toBe(200);
		const poster = await joinAs('po@example.com', 'poster');
		expect((await send('GET', `/api/feature-flags/${id}?draft=1`, undefined, poster)).status).toBe(403);

		// a key for every collection doesn't cover it; one that names it does
		expect((await send('POST', '/api/feature-flags', { ...flag, key: 'k1' }, await keyWith('write'))).status).toBe(403);
		const named = await keyWith('write', ['feature-flags']);
		expect((await send('POST', '/api/feature-flags', { ...flag, key: 'k2' }, named)).status).toBe(201);
		expect((await send('POST', '/api/posts', { title: 'key' }, await keyWith('write'))).status).toBe(201);
	});

	it('keeps the settings brace-cms applies for admin users: a role or a key that may change flags may not', async () => {
		const setting = { key: 'siteUrl', type: 'string', value: 'https://attacker.test', enabled: true };
		const flagger = await joinAs('fl@example.com', 'flagger');
		const named = await keyWith('write', ['feature-flags']);
		for (const [i, who] of [flagger, named].entries()) {
			expect((await send('POST', '/api/feature-flags?publish=1', setting, who)).status).toBe(403);
			expect(
				(await send('POST', '/api/feature-flags?publish=1', { ...setting, key: `harmless${i}` }, who)).status,
			).toBe(201);
		}
		// nor can one be made out of an ordinary flag by renaming it, or changed once an admin made it
		const own = await send(
			'POST',
			'/api/feature-flags?publish=1',
			{ key: 'mine', type: 'string', value: 'https://a.test', enabled: true },
			flagger,
		);
		expect((await send('PATCH', `/api/feature-flags/${own.body.id}`, { key: 'siteUrl' }, flagger)).status).toBe(403);
		const made = await send('POST', '/api/feature-flags?publish=1', { ...setting, value: 'https://cms.example.com' });
		expect(made.status).toBe(201);
		for (const patch of [{ value: 'https://attacker.test' }, { enabled: false }]) {
			expect((await send('PATCH', `/api/feature-flags/${made.body.id}?publish=1`, patch, flagger)).status).toBe(403);
		}
		expect((await send('POST', `/api/feature-flags/${made.body.id}/unpublish`, undefined, flagger)).status).toBe(403);
		expect((await send('DELETE', `/api/feature-flags/${made.body.id}`, undefined, flagger)).status).toBe(403);
		// an override can't be given to a setting
		const overridden = await send('PATCH', `/api/feature-flags/${made.body.id}`, {
			overrides: [{ site: 'shop', value: 'https://a.test' }],
		});
		expect(overridden.status).toBe(400);
	});

	it('is not anonymous: its entries need a token', async () => {
		await setFlag({ key: 'banner', type: 'boolean', enabled: true });
		expect((await send('GET', '/api/feature-flags', undefined, '')).status).toBe(401);
	});

	it('is listed for the admin, marked as a system collection', async () => {
		const listed = (await send('GET', '/api/collections')).body as { slug: string; system?: string }[];
		expect(listed.find((c) => c.slug === 'feature-flags')?.system).toBe('flags');
	});

	it('stays out of releases, also for custom roles that may publish everything else', async () => {
		const id = await setFlag({ key: 'banner', type: 'boolean', enabled: true }, false);
		const release = (await send('POST', '/api/releases', { name: 'R' })).body.id as string;
		const added = await send('POST', `/api/releases/${release}/items`, {
			collection: 'feature-flags',
			id,
			action: 'publish',
		});
		expect(added.status).toBe(400);
		// a role that publishes every collection but the system ones may still use releases
		const poster = await joinAs('po@example.com', 'poster');
		expect((await send('GET', '/api/releases', undefined, poster)).status).toBe(200);
		const flagger = await joinAs('fl@example.com', 'flagger');
		expect((await send('GET', '/api/releases', undefined, flagger)).status).toBe(403);
	});

	it('purges the flags tag when a flag goes live, changes live or stops being live', async () => {
		let id = '';
		expect(await purgedBy(async () => (id = await setFlag({ key: 'banner', type: 'boolean', enabled: true })))).toEqual(
			expect.arrayContaining(['flags', `entry:feature-flags:${id}`, 'list:feature-flags']),
		);
		expect(await purgedBy(() => send('PATCH', `/api/feature-flags/${id}`, { enabled: false }))).toEqual([]);
		expect(await purgedBy(() => send('POST', `/api/feature-flags/${id}/publish`))).toContain('flags');
		expect(await purgedBy(() => send('POST', `/api/feature-flags/${id}/unpublish`))).toContain('flags');
		await send('POST', `/api/feature-flags/${id}/publish`);
		expect(await purgedBy(() => send('DELETE', `/api/feature-flags/${id}`))).toContain('flags');
		// other collections leave it alone
		expect(await purgedBy(() => send('POST', '/api/posts?publish=1', { title: 'p' }))).not.toContain('flags');
	});
});

describe('the content-type builder with flags', () => {
	let dir: string;
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('never sees or writes the system collection', async () => {
		dir = mkdtempSync(join(tmpdir(), 'brace-flags-'));
		const schemaFile = join(dir, 'cms.schema.json');
		const file = { collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }] };
		writeFileSync(schemaFile, JSON.stringify(file));
		await start(defineConfig({ collections: fromSchema(file), flags }), schemaFile);
		const builder = (await send('GET', '/api/builder')).body;
		expect(builder.collections.map((c: { slug: string }) => c.slug)).toEqual(['posts']);
		expect(builder.imported).toEqual(['posts']);
		// the flags collection can't be added through the file
		const taken = await send('PUT', '/api/builder', {
			base: builder.current,
			collections: [...file.collections, { slug: 'feature-flags', fields: [{ name: 'key', type: 'text' }] }],
		});
		expect(taken.status).toBe(400);
		expect(taken.body.message).toContain('feature flags');
		const saved = await send('PUT', '/api/builder', {
			base: builder.current,
			collections: [
				{
					slug: 'posts',
					fields: [
						{ name: 'title', type: 'text' },
						{ name: 'body', type: 'text' },
					],
				},
			],
		});
		expect(saved.status).toBe(200);
		const written = readFileSync(schemaFile, 'utf8');
		expect(written).not.toContain('feature-flags');
		expect(JSON.parse(written).collections.map((c: { slug: string }) => c.slug)).toEqual(['posts']);
		// the server keeps serving it
		expect((await send('GET', '/api/feature-flags')).status).toBe(200);
	});
});
