import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';

const config = defineConfig({
	url: 'https://cms.example.test',
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	auth: { magicLinks: true },
	collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
});

async function setup(options: { config?: typeof config } = {}) {
	const sent: Message[] = [];
	const db = openDb(':memory:');
	const app = await createApp({
		config: options.config ?? config,
		db,
		sendEmail: async (_smtp, message) => void sent.push(message),
	});
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
		});
	const res = await post('/api/auth/setup', { email: 'a@example.test', password: 'password123' });
	const { token } = (await res.json()) as { token: string };
	/** The token in the last email sent. */
	const lastToken = async () => {
		await new Promise((resolve) => setImmediate(resolve));
		return sent.at(-1)?.text.match(/token=([\w-]+)/)?.[1] ?? '';
	};
	return { app, db, post, token, sent, lastToken };
}

describe('password reset and magic links', () => {
	it('removes the passkeys of the user, so one added from a stolen session does not stay', async () => {
		const { post, db, lastToken } = await setup();
		const user = db.prepare('SELECT id FROM users').get() as { id: string };
		db.prepare(
			"INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, name, created_at) VALUES ('c1', ?, x'00', 0, '[]', 'Laptop', '2026-01-01')",
		).run(user.id);
		await post('/api/auth/password-reset', { email: 'a@example.test' });
		expect(
			(await post('/api/auth/password-reset/confirm', { token: await lastToken(), password: 'new-password-1' })).status,
		).toBe(200);
		expect(db.prepare('SELECT count(*) AS n FROM passkeys').get()).toEqual({ n: 0 });
	});

	it('resets a password with a link that works once, and ends the old sessions', async () => {
		const { app, post, token, lastToken, db } = await setup();
		expect((await post('/api/auth/password-reset', { email: 'a@example.test' })).status).toBe(202);
		const link = await lastToken();
		expect(link).not.toBe('');
		expect(JSON.stringify(db.prepare('SELECT * FROM auth_tokens').all())).not.toContain(link);
		expect((await post('/api/auth/password-reset/confirm', { token: link, password: 'short' })).status).toBe(400);
		expect((await post('/api/auth/password-reset/confirm', { token: link, password: 'new-password-1' })).status).toBe(
			200,
		);
		expect((await post('/api/auth/password-reset/confirm', { token: link, password: 'another-pass-2' })).status).toBe(
			404,
		);
		expect((await app.request('/api/auth/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
		expect((await post('/api/auth/login', { email: 'a@example.test', password: 'new-password-1' })).status).toBe(200);
	});

	it('answers the same for an unknown email, and sends nothing', async () => {
		const { post, sent } = await setup();
		const known = await post('/api/auth/password-reset', { email: 'a@example.test' });
		const unknown = await post('/api/auth/password-reset', { email: 'nobody@example.test' });
		expect([unknown.status, await unknown.json()]).toEqual([known.status, await known.json()]);
		await new Promise((resolve) => setImmediate(resolve));
		expect(sent).toHaveLength(1);
	});

	it('limits how often a link is asked for, the same for any email', async () => {
		const { post } = await setup();
		const statuses = [];
		for (let i = 0; i < 6; i++)
			statuses.push((await post('/api/auth/password-reset', { email: 'nobody@example.test' })).status);
		expect(statuses).toEqual([202, 202, 202, 202, 202, 429]);
	});

	it('signs in with a magic link, once, and a token of another kind does not work', async () => {
		const { post, lastToken } = await setup();
		await post('/api/auth/magic-link', { email: 'a@example.test' });
		const link = await lastToken();
		expect((await post('/api/auth/password-reset/confirm', { token: link, password: 'new-password-1' })).status).toBe(
			404,
		);
		const signedIn = await post('/api/auth/magic-link/confirm', { token: link });
		expect(signedIn.status).toBe(200);
		expect(((await signedIn.json()) as { token: string }).token).toBeTruthy();
		expect((await post('/api/auth/magic-link/confirm', { token: link })).status).toBe(404);
	});

	it('does not work after it expires', async () => {
		const { post, db, lastToken } = await setup();
		await post('/api/auth/magic-link', { email: 'a@example.test' });
		const link = await lastToken();
		db.prepare('UPDATE auth_tokens SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
		expect((await post('/api/auth/magic-link/confirm', { token: link })).status).toBe(404);
	});

	it('still asks for the code of two-factor login', async () => {
		const { app, post, token, lastToken, db } = await setup();
		const as = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
		await app.request('/api/auth/two-factor/setup', { method: 'POST', headers: as });
		db.prepare('UPDATE users SET totp_enabled_at = ?').run(new Date().toISOString());
		await post('/api/auth/magic-link', { email: 'a@example.test' });
		const result = (await (await post('/api/auth/magic-link/confirm', { token: await lastToken() })).json()) as Record<
			string,
			unknown
		>;
		expect(result.twoFactor).toBe(true);
		expect(result.token).toBeUndefined();
	});

	it('builds the link from the config, not from the Host header', async () => {
		const { post, sent, lastToken } = await setup();
		await post('/api/auth/password-reset', { email: 'a@example.test' }, { host: 'evil.example' });
		await lastToken();
		expect(sent[0].text).toContain('https://cms.example.test/reset?token=');
		expect(sent[0].text).not.toContain('evil.example');
	});

	it('has no magic links unless the config asks, and no links without email and url', async () => {
		const { post, sent } = await setup({ config: defineConfig({ ...config, auth: {} }) });
		expect((await post('/api/auth/magic-link', { email: 'a@example.test' })).status).toBe(404);
		expect((await post('/api/auth/password-reset', { email: 'a@example.test' })).status).toBe(202);
		expect(sent.length).toBeLessThanOrEqual(1);
		expect(() => defineConfig({ collections: [], auth: { magicLinks: true } })).toThrow(
			'auth.magicLinks needs email and url',
		);
		expect(() => defineConfig({ collections: [], url: 'https://cms.example.test/admin' })).toThrow(
			'url must be an address with no path',
		);
	});
});
