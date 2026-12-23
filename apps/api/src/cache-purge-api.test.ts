// The purge API under /api/configuration/cache and the `cache` permission.
import { afterEach, describe, expect, it } from 'vitest';
import { type Config, defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const fields = [{ name: 'title', type: 'text' as const, required: true }];
const collections = [{ slug: 'posts', access: { read: 'public' as const }, fields }];
const purge = {
	provider: 'url' as const,
	url: 'http://localhost:9/purge',
	headers: { authorization: 'Bearer {env:X}' },
};
const withPurge = defineConfig({
	collections,
	cache: { purge },
	roles: { cdn: { collections: {}, cache: true }, plain: { collections: {} } },
});
const without = defineConfig({ collections });

const password = 'correct horse';
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

async function start(config: Config = withPurge) {
	const db = openDb(':memory:');
	const app = await createApp({
		config,
		db,
		env: { X: 'token' },
		webhookFetch: (async () => new Response(null)) as unknown as typeof fetch,
	});
	apps.push(app);
	const send = async (method: string, path: string, body?: unknown, as = '') => {
		const res = await app.request(path, {
			method,
			headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: res.status, body: (await res.json().catch(() => null)) as any };
	};
	const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password })).body.token as string;
	const join = async (role: string) => {
		const invite = await send('POST', '/api/users/invites', { email: `${role}@example.com`, role }, admin);
		const res = await send('POST', `/api/auth/invite/${invite.body.token}`, { password });
		return res.body.token as string;
	};
	const made = await send('POST', '/api/keys', { name: 'k', access: 'write' }, admin);
	const key = made.body.key as string;
	return { db, send, admin, join, key };
}

describe('the cache purge API', () => {
	it('lets an admin and a role with cache in, and refuses editors, plain roles, keys and anonymous', async () => {
		const { send, admin, join, key } = await start();
		const editor = await join('editor');
		const cdn = await join('cdn');
		const plain = await join('plain');
		for (const [token, status] of [
			[admin, 200],
			[cdn, 200],
			[editor, 403],
			[plain, 403],
			[key, 403],
			['', 401],
		] as const) {
			expect((await send('GET', '/api/configuration/cache', undefined, token)).status).toBe(status);
			expect((await send('POST', '/api/configuration/cache/purge', {}, token)).status).toBe(
				status === 200 ? 202 : status,
			);
		}
		const me = await send('GET', '/api/auth/me', undefined, cdn);
		expect(me.body.permissions?.cache ?? me.body.user?.permissions?.cache).toBe(true);
	});

	it('purges everything or one collection', async () => {
		const { db, send, admin } = await start();
		const tagsQueued = () =>
			(db.prepare("SELECT payload FROM webhook_deliveries WHERE event = 'cache.purge' ORDER BY id").all() as any[]).map(
				(row) => (JSON.parse(row.payload).tags as string[]).sort(),
			);
		const all = await send('POST', '/api/configuration/cache/purge', undefined, admin);
		expect(all).toMatchObject({ status: 202, body: { queued: 1 } });
		const one = await send('POST', '/api/configuration/cache/purge', { collection: 'posts' }, admin);
		expect(one).toMatchObject({ status: 202, body: { queued: 2 } });
		expect(tagsQueued()).toEqual([['brace'], ['collection:posts', 'list:posts']]);
	});

	it('answers an unknown or prototype collection name without a 500', async () => {
		const { send, admin } = await start();
		for (const name of ['nope', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			const res = await send('POST', '/api/configuration/cache/purge', { collection: name }, admin);
			expect(res.status).toBe(404);
		}
		expect((await send('POST', '/api/configuration/cache/purge', { collection: 5 }, admin)).status).toBe(400);
		expect((await send('POST', '/api/configuration/cache/purge', { collection: ['posts'] }, admin)).status).toBe(400);
	});

	it('says so when no purge is configured', async () => {
		const { send, admin } = await start(without);
		expect((await send('GET', '/api/configuration/cache', undefined, admin)).body).toEqual({
			configured: false,
			provider: null,
			recent: [],
		});
		const res = await send('POST', '/api/configuration/cache/purge', {}, admin);
		expect(res).toMatchObject({ status: 409, body: { error: 'cache_not_configured' } });
	});

	it('writes an audit row and lists the queued purge, without tokens or header values', async () => {
		const { db, send, admin } = await start();
		await send('POST', '/api/configuration/cache/purge', { collection: 'posts' }, admin);
		const row = db.prepare("SELECT * FROM audit_log WHERE action = 'cache.purge'").get() as any;
		expect(row.collection).toBe('posts');
		expect(JSON.parse(row.details)).toEqual({ tags: ['collection:posts', 'list:posts'] });

		const info = await send('GET', '/api/configuration/cache', undefined, admin);
		expect(info.body.configured).toBe(true);
		expect(info.body.provider).toBe('url');
		expect(info.body.recent).toHaveLength(1);
		expect(info.body.recent[0]).toMatchObject({
			event: 'cache.purge',
			payload: { tags: ['collection:posts', 'list:posts'] },
		});
		const text = JSON.stringify(info.body);
		expect(text).not.toContain('Bearer');
		expect(text).not.toContain('localhost');
	});
});
