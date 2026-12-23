// GET /api/configuration/environment: for admins and keys made with `environment`; never a secret, never what the
// config does not declare.
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const SECRET = 'zqxj-session-secret-value-1234567890';
const AWS = 'aws-undeclared-secret-value';
const config = defineConfig({
	collections: [{ slug: 'posts', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' as const }] }],
	env: {
		SESSION_SECRET: { required: true, secret: true, description: 'Signs sessions.' },
		SITE_NAME: { type: 'string' },
	},
	flags: [
		{ key: 'open', type: 'boolean', value: true, public: true },
		{ key: 'hidden', type: 'string', value: 'private-flag-value' },
	],
});
const env = { SESSION_SECRET: SECRET, SITE_NAME: 'Brace', NODE_ENV: 'production', AWS_SECRET_ACCESS_KEY: AWS };

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

async function start(cfg = config, version?: string) {
	const app = await createApp({ config: cfg, db: openDb(':memory:'), env, version });
	apps.push(app);
	const call = (path: string, as = '', method = 'GET', body?: unknown) =>
		app.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(as ? { authorization: `Bearer ${as}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const send = async (path: string, as = '', method = 'GET', body?: unknown) => {
		const res = await call(path, as, method, body);
		const text = await res.text();
		return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
	};
	const admin = (await send('/api/auth/setup', '', 'POST', { email: 'admin@example.com', password: 'correct horse' }))
		.body.token as string;
	const join = async (role: string) => {
		const invite = await send('/api/users/invites', admin, 'POST', { email: `${role}@example.com`, role });
		return (await send(`/api/auth/invite/${invite.body.token}`, '', 'POST', { password: 'long enough' })).body
			.token as string;
	};
	// scoped to posts, as a key for the environment alone is: it can't read the flags collection
	const key = async (environment?: boolean, collections = ['posts']) =>
		(await send('/api/keys', admin, 'POST', { name: `k${Math.random()}`, access: 'read', environment, collections }))
			.body.key as string;
	return { send, admin, join, key };
}

describe('GET /api/configuration/environment', () => {
	it('gives an admin the version, variables, config values and settings', async () => {
		const { send, admin } = await start(config, '1.2.3');
		const res = await send('/api/configuration/environment', admin);
		expect(res.status).toBe(200);
		expect(Object.keys(res.body).sort()).toEqual(['config', 'nodeEnv', 'settings', 'variables', 'version']);
		expect(res.body.version).toBe('1.2.3');
		expect(res.body.nodeEnv).toBe('production');
		expect(res.body.config).toEqual([]);
		const session = res.body.variables.find((v: { name: string }) => v.name === 'SESSION_SECRET');
		expect(session).toMatchObject({ set: true, valid: true, secret: true, required: true });
		expect(res.body.variables.find((v: { name: string }) => v.name === 'SITE_NAME')).toMatchObject({ value: 'Brace' });
		expect(res.body.settings.flags).toEqual({ open: true, hidden: 'private-flag-value' });
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		expect(res.headers.get('cache-tag')).toBeNull();
	});

	it('has a null version when none is given, and no flags without flags in the config', async () => {
		const { send, admin } = await start(defineConfig({ collections: config.collections }));
		const res = await send('/api/configuration/environment', admin);
		expect(res.status).toBe(200);
		expect(res.body.version).toBeNull();
		expect(res.body.settings).toEqual({});
	});

	it('opens to a key made with environment, and to no other key, editor or stranger', async () => {
		const { send, admin, join, key } = await start();
		const path = '/api/configuration/environment';
		expect((await send(path, await key(true))).status).toBe(200);
		expect((await send(path, await key(false))).status).toBe(403);
		expect((await send(path, await key())).status).toBe(403);
		expect((await send(path, await join('editor'))).status).toBe(403);
		expect((await send(path)).status).toBe(401);
		expect((await send(path, 'not-a-token')).status).toBe(401);
		expect((await send(path, admin)).status).toBe(200);
	});

	it('gives a key with environment only the public flags, an admin all of them', async () => {
		const { send, admin, key } = await start();
		const path = '/api/configuration/environment';
		expect((await send(path, await key(true))).body.settings.flags).toEqual({ open: true });
		expect((await send(path, admin)).body.settings.flags).toEqual({ open: true, hidden: 'private-flag-value' });
		// a key that reads every collection reads the flags too, as it does from GET /api/flags
		const wide = await send('/api/keys', admin, 'POST', { name: 'wide', access: 'read', environment: true });
		expect((await send(path, wide.body.key)).body.settings.flags).toEqual({ open: true, hidden: 'private-flag-value' });
	});

	it('never shows a secret value or length, nor a variable the config does not declare', async () => {
		const { send, admin, key } = await start();
		for (const as of [admin, await key(true)]) {
			const res = await send('/api/configuration/environment', as);
			expect(res.text).not.toContain(SECRET);
			expect(res.text).not.toContain(AWS);
			expect(res.text).not.toContain('AWS_SECRET_ACCESS_KEY');
			expect(res.text).not.toContain(String(SECRET.length));
			expect(res.text.toLowerCase()).not.toContain('"length"');
			const session = res.body.variables.find((v: { name: string }) => v.name === 'SESSION_SECRET');
			expect(Object.keys(session)).not.toContain('value');
		}
	});

	it('opens nothing else to a key with environment', async () => {
		const { send, key } = await start();
		const env = await key(true);
		expect((await send('/api/configuration/cache', env)).status).toBe(403);
		expect((await send('/api/configuration/flags', env)).status).toBe(403);
		expect((await send('/api/users', env)).status).toBe(403);
		expect((await send('/api/keys', env)).status).toBe(403);
	});
});
