// The `environment` option of API keys, and the guard that lets them in with admins.
import { Hono } from 'hono';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp, mayReadEnvironment, type Principal } from './app.ts';
import { openDb } from './db.ts';
import { createKeys } from './keys.ts';
import { createRoles } from './roles.ts';

const config = defineConfig({
	collections: [
		{ slug: 'posts', fields: [{ name: 'title', type: 'text' as const }] },
		{ slug: 'pages', fields: [{ name: 'title', type: 'text' as const }] },
	],
});

const password = 'correct horse';
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

async function start() {
	const app = await createApp({ config, db: openDb(':memory:') });
	apps.push(app);
	const send = async (method: string, path: string, body?: unknown, as = '', raw?: string) => {
		const res = await app.request(path, {
			method,
			headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
			body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
		});
		return { status: res.status, body: (await res.json().catch(() => null)) as any };
	};
	const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password })).body.token as string;
	const join = async (role: string) => {
		const invite = await send('POST', '/api/users/invites', { email: `${role}@example.com`, role }, admin);
		return (await send('POST', `/api/auth/invite/${invite.body.token}`, { password })).body.token as string;
	};
	return { send, admin, join };
}

describe('the environment option of a key', () => {
	it('is false unless asked for, and is stored and listed', async () => {
		const { send, admin } = await start();
		const plain = await send('POST', '/api/keys', { name: 'plain', access: 'read' }, admin);
		const diff = await send('POST', '/api/keys', { name: 'diff', access: 'read', environment: true }, admin);
		const off = await send('POST', '/api/keys', { name: 'off', access: 'read', environment: false }, admin);
		expect(plain.status).toBe(201);
		expect(plain.body.environment).toBe(false);
		expect(diff.body.environment).toBe(true);
		expect(off.body.environment).toBe(false);
		const list = (await send('GET', '/api/keys', undefined, admin)).body as { id: string; environment: boolean }[];
		const flag = (id: string) => list.find((one) => one.id === id)?.environment;
		expect([flag(plain.body.id), flag(diff.body.id), flag(off.body.id)]).toEqual([false, true, false]);
		expect(JSON.stringify(list)).not.toContain(diff.body.key);
	});

	it('must be a boolean, and is not taken from an inherited or prototype key', async () => {
		const { send, admin } = await start();
		for (const environment of ['yes', 1, 'constructor', null, {}]) {
			const res = await send('POST', '/api/keys', { name: 'k', access: 'read', environment }, admin);
			// null is the same as not set
			expect(res.status).toBe(environment === null ? 201 : 400);
			if (environment !== null) expect(Object.keys(res.body.issues)).toEqual(['environment']);
		}
		const proto = '{"name":"p","access":"read","__proto__":{"environment":true},"constructor":{"environment":true}}';
		const res = await send('POST', '/api/keys', undefined, admin, proto);
		expect(res.status).toBe(201);
		expect(res.body.environment).toBe(false);
		for (const access of ['constructor', '__proto__']) {
			expect((await send('POST', '/api/keys', { name: 'k', access, environment: true }, admin)).status).toBe(400);
		}
	});

	it('is granted by admins only', async () => {
		const { send, admin, join } = await start();
		const editor = await join('editor');
		const body = { name: 'diff', access: 'read', environment: true };
		expect((await send('POST', '/api/keys', body, editor)).status).toBe(403);
		expect((await send('POST', '/api/keys', body, '')).status).toBe(401);
		// not even a key that has it
		const { key } = (await send('POST', '/api/keys', body, admin)).body;
		expect((await send('POST', '/api/keys', body, key)).status).toBe(403);
		expect((await send('GET', '/api/keys', undefined, key)).status).toBe(403);
		expect((await send('GET', '/api/keys', undefined, editor)).status).toBe(403);
	});

	it('is noted in the audit log with the key', async () => {
		const { send, admin } = await start();
		await send('POST', '/api/keys', { name: 'diff', access: 'read', environment: true }, admin);
		await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin);
		const { docs } = (await send('GET', '/api/audit?action=key.create', undefined, admin)).body as {
			docs: { details: { name: string; environment: boolean } }[];
		};
		const byName = Object.fromEntries(docs.map((row) => [row.details.name, row.details.environment]));
		expect(byName).toEqual({ diff: true, site: false });
	});

	it('opens nothing but the environment: no collection, no write, no other settings', async () => {
		const { send, admin } = await start();
		const post = (await send('POST', '/api/posts', { title: 'Draft' }, admin)).body.id as string;
		const { key } = (
			await send(
				'POST',
				'/api/keys',
				{ name: 'diff', access: 'read', collections: ['posts'], environment: true },
				admin,
			)
		).body;
		const bare = (await send('POST', '/api/keys', { name: 'bare', access: 'read', collections: ['posts'] }, admin)).body
			.key;
		// the same as a key without the flag, which reads published entries of its collection only
		for (const token of [key, bare]) {
			expect((await send('GET', '/api/posts', undefined, token)).status).toBe(200);
			expect((await send('GET', '/api/posts', undefined, token)).body.docs).toEqual([]);
			expect((await send('GET', `/api/posts/${post}?draft=1`, undefined, token)).status).not.toBe(200);
			expect((await send('GET', '/api/pages', undefined, token)).status).toBe(403);
			expect((await send('POST', '/api/posts', { title: 'x' }, token)).status).toBe(403);
			expect((await send('PATCH', `/api/posts/${post}`, { title: 'x' }, token)).status).toBe(403);
			expect((await send('DELETE', `/api/posts/${post}`, undefined, token)).status).toBe(403);
			expect((await send('GET', '/api/configuration/cache', undefined, token)).status).toBe(403);
			expect((await send('GET', '/api/users', undefined, token)).status).toBe(403);
			expect((await send('GET', '/api/audit', undefined, token)).status).toBe(403);
		}
	});

	it('is part of the key a token belongs to, and of nothing else', async () => {
		const db = openDb(':memory:');
		const keys = createKeys(db, ['posts']);
		const make = async (body: object) =>
			(
				await new Hono().post('/', keys.handlers.create).request('/', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				})
			).json() as Promise<{ key: string }>;
		const diff = await make({ name: 'diff', access: 'read', environment: true });
		const plain = await make({ name: 'plain', access: 'read' });
		expect(keys.keyForToken(diff.key)).toEqual({
			id: expect.any(String),
			name: 'diff',
			access: 'read',
			collections: null,
			environment: true,
		});
		expect(keys.keyForToken(plain.key)).toMatchObject({ environment: false });
		db.close();
	});
});

describe('the guard of the environment routes', () => {
	const roles = createRoles(config);
	const user = (role: string): Principal => ({
		type: 'user',
		site: null,
		user: { id: 'u', email: `${role}@example.com`, role } as never,
	});
	const key = (environment: boolean, access: 'read' | 'write' = 'write'): Principal => ({
		type: 'key',
		site: null,
		key: { id: 'k', name: 'k', access, collections: null, environment },
	});

	it('lets in admins and keys with environment', () => {
		expect(mayReadEnvironment(user('admin'), roles.of)).toBe(true);
		expect(mayReadEnvironment(key(true), roles.of)).toBe(true);
		expect(mayReadEnvironment(key(true, 'read'), roles.of)).toBe(true);
	});

	it('refuses editors, authors, other keys, visitors, previews and anonymous', () => {
		expect(mayReadEnvironment(user('editor'), roles.of)).toBe(false);
		expect(mayReadEnvironment(user('author'), roles.of)).toBe(false);
		expect(mayReadEnvironment(key(false), roles.of)).toBe(false);
		expect(mayReadEnvironment({ type: 'anonymous', site: null }, roles.of)).toBe(false);
		expect(mayReadEnvironment({ type: 'system', name: 'x', depth: 0, site: null } as never, roles.of)).toBe(false);
		expect(mayReadEnvironment({ type: 'visitor', visitor: {} as never, site: null }, roles.of)).toBe(false);
		expect(mayReadEnvironment({ type: 'preview', collection: 'posts', id: 'x', site: null }, roles.of)).toBe(false);
	});
});

describe('the environment column', () => {
	it('is added to the keys of an older database, which keep their access', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const path = join(dir, 'old.db');
		try {
			const old = new DatabaseSync(path);
			old.exec(`
				CREATE TABLE api_keys (
					id TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
					access TEXT NOT NULL CHECK (access IN ('read', 'write')),
					collections TEXT CHECK (collections IS NULL OR json_valid(collections)),
					created_at TEXT NOT NULL, last_used_at TEXT
				);
				INSERT INTO api_keys (id, name, prefix, key_hash, access, created_at) VALUES ('k1', 'Old', 'bk_abc', 'h', 'write', '2026-01-01');
			`);
			old.close();
			const opened = openDb(path);
			expect(opened.prepare('SELECT id, access, environment FROM api_keys').all()).toEqual([
				{ id: 'k1', access: 'write', environment: 0 },
			]);
			opened.close();
			// opening it again changes nothing
			const again = openDb(path);
			expect(again.prepare('SELECT environment FROM api_keys').all()).toEqual([{ environment: 0 }]);
			again.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
