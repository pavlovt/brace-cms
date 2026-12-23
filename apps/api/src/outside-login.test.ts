import { describe, expect, it } from 'vitest';
import { defineConfig, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

// as a proxy would: it puts the address of who signed in into a header
const resolveUser: NonNullable<NonNullable<Config['auth']>['resolveUser']> = ({ request }) => {
	const email = request.headers.get('x-user');
	return email ? { email, role: request.headers.get('x-role') ?? undefined } : null;
};
const collections: Config['collections'] = [{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] }];
const admin = { email: 'admin@example.com', password: 'correct horse' };

const start = async (auth: Config['auth'] = { resolveUser }, trustProxy?: Config['trustProxy']) => {
	const db = openDb(':memory:');
	const app = await createApp({ config: defineConfig({ collections, auth, trustProxy }), db });
	const send = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	return { db, send };
};
const editor = { 'x-user': 'Eve@Example.com', 'x-role': 'editor' };

describe('outside logins', () => {
	it('signs in a user the app knows, without storing them', async () => {
		const { db, send } = await start();
		const me = await send('GET', '/api/auth/me', editor);
		expect(await me.json()).toMatchObject({
			user: { id: 'outside:eve@example.com', email: 'eve@example.com', role: 'editor' },
			outside: true,
		});
		expect((await send('POST', '/api/pages', editor, { title: 'Hello' })).status).toBe(201);
		expect((await send('GET', '/api/users', editor)).status).toBe(403);
		expect(db.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
		expect(db.prepare("SELECT actor FROM audit_log WHERE action = 'entry.create'").get()).toEqual({
			actor: 'eve@example.com',
		});
	});

	it('takes the stored role of a user with the same email', async () => {
		const { send } = await start();
		await send('POST', '/api/auth/setup', {}, admin);
		const me = await send('GET', '/api/auth/me', { 'x-user': admin.email, 'x-role': 'author' });
		expect(await me.json()).toMatchObject({ user: { role: 'admin' } });
	});

	it('refuses a user without a role it knows', async () => {
		const { send } = await start();
		for (const headers of [
			{ 'x-user': 'new@example.com' } as Record<string, string>,
			{ 'x-user': 'new@example.com', 'x-role': 'boss' },
		]) {
			const res = await send('GET', '/api/pages?draft=1', headers);
			expect([res.status, await res.json()]).toEqual([403, { error: 'no_role' }]);
		}
	});

	it('ignores the login on a change sent from another origin, scheme, or Sec-Fetch-Site', async () => {
		const { send } = await start();
		const from = (headers: Record<string, string>) =>
			send('POST', '/api/pages', { ...editor, host: 'cms.test', ...headers }, { title: 'x' });
		expect((await from({ origin: 'https://evil.test' })).status).toBe(401);
		expect((await from({ origin: 'null' })).status).toBe(401);
		// scheme mismatch: http request must reject https origin
		expect((await from({ origin: 'https://cms.test' })).status).toBe(401);
		// without trustProxy, x-forwarded-proto and x-forwarded-host are ignored
		expect((await from({ origin: 'https://cms.test', 'x-forwarded-proto': 'https' })).status).toBe(401);
		expect((await from({ origin: 'http://other.test', 'x-forwarded-host': 'other.test' })).status).toBe(401);
		// Sec-Fetch-Site rejects cross-site and same-site even without Origin, accepts same-origin and none
		expect((await from({ 'sec-fetch-site': 'cross-site' })).status).toBe(401);
		expect((await from({ 'sec-fetch-site': 'same-site' })).status).toBe(401);
		expect((await from({ 'sec-fetch-site': 'same-origin' })).status).toBe(201);
		expect((await from({ 'sec-fetch-site': 'none' })).status).toBe(201);
		// Referer fallback when Origin is absent
		expect((await from({ referer: 'https://evil.test/page' })).status).toBe(401);
		expect((await from({ referer: 'https://cms.test/page' })).status).toBe(401);
		expect((await from({ referer: 'http://cms.test/page' })).status).toBe(201);
		// Same scheme + host matches
		expect((await from({ origin: 'http://cms.test', 'sec-fetch-site': 'same-origin' })).status).toBe(201);
		// Sec-Fetch-Site: same-origin still validates Origin scheme
		expect((await from({ origin: 'https://cms.test', 'sec-fetch-site': 'same-origin' })).status).toBe(401);
		// Safe GET requests are allowed even with cross-site Sec-Fetch-Site
		expect(
			(await send('GET', '/api/pages?draft=1', { ...editor, host: 'cms.test', 'sec-fetch-site': 'cross-site' })).status,
		).toBe(200);

		// With trustProxy: true, x-forwarded-proto and x-forwarded-host determine expected origin
		const proxied = await start({ resolveUser }, true);
		expect(
			(
				await proxied.send(
					'POST',
					'/api/pages',
					{
						...editor,
						host: 'internal:4000',
						'x-forwarded-host': 'cms.test',
						'x-forwarded-proto': 'https',
						origin: 'https://cms.test',
					},
					{ title: 'x' },
				)
			).status,
		).toBe(201);
		expect(
			(
				await proxied.send(
					'POST',
					'/api/pages',
					{
						...editor,
						host: 'internal:4000',
						'x-forwarded-host': 'cms.test',
						'x-forwarded-proto': 'https',
						origin: 'http://cms.test',
					},
					{ title: 'x' },
				)
			).status,
		).toBe(401);

		// With trustProxy: 2, selects the 2nd hop from the right
		const twoHops = await start({ resolveUser }, 2);
		expect(
			(
				await twoHops.send(
					'POST',
					'/api/pages',
					{
						...editor,
						host: 'internal:4000',
						'x-forwarded-host': 'spoof.test, cms.test, edge.internal',
						'x-forwarded-proto': 'http, https, http',
						origin: 'https://cms.test',
					},
					{ title: 'x' },
				)
			).status,
		).toBe(201);
	});

	it('comes after API keys and before sessions', async () => {
		const { send } = await start();
		const { token } = (await (await send('POST', '/api/auth/setup', {}, admin)).json()) as { token: string };
		const bearer = { authorization: `Bearer ${token}` };
		const { key } = (await (await send('POST', '/api/keys', bearer, { name: 'k', access: 'read' })).json()) as {
			key: string;
		};
		expect((await send('GET', '/api/users', { ...editor, ...bearer })).status).toBe(403);
		expect((await send('POST', '/api/pages', { ...editor, authorization: `Bearer ${key}` }, {})).status).toBe(403);
		expect((await send('GET', '/api/users', bearer)).status).toBe(200);
	});

	it('answers 500 when the function fails', async () => {
		const { send } = await start({
			resolveUser: () => {
				throw new Error('no');
			},
		});
		expect((await send('GET', '/api/pages')).status).toBe(500);
	});

	it('can replace password login', async () => {
		const { send } = await start({ resolveUser, passwordLogin: false });
		expect(await (await send('GET', '/api/auth/status')).json()).toEqual({
			setupRequired: false,
			outside: true,
			passwordLogin: false,
		});
		for (const path of ['/api/auth/setup', '/api/auth/login', '/api/auth/login/code', '/api/auth/invite/x']) {
			const res = await send('POST', path, {}, admin);
			expect([res.status, await res.json()], path).toEqual([404, { error: 'password_login_off' }]);
		}
	});

	it('is checked in the config', () => {
		expect(() => defineConfig({ collections, auth: { passwordLogin: false } })).toThrow(/resolveUser/);
		expect(() => defineConfig({ collections, auth: { resolveUser: 'x' as never } })).toThrow(/function/);
	});
});
