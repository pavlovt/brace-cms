import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { totp } from './auth.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: {
		links: {
			verify: 'https://site.example.test/verify?t={token}',
			reset: 'https://site.example.test/reset?t={token}',
			magic: 'https://site.example.test/in?t={token}',
		},
	},
	collections: [],
});

async function setup() {
	const sent: string[] = [];
	const db = openDb(':memory:');
	const app = await createApp({ config, db, sendEmail: async (_smtp, message) => void sent.push(message.text) });
	const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body ?? {}),
		});
	const { token: admin } = (await (
		await post('/api/auth/setup', { email: 'admin@example.test', password: 'password123' })
	).json()) as { token: string };
	const asAdmin = { authorization: `Bearer ${admin}` };
	await post('/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1' });
	await new Promise((resolve) => setImmediate(resolve));
	await post('/api/visitors/verify/confirm', {
		token: decodeURIComponent(sent[0].match(/t=([\w%-]+)/)![1]),
		password: 'visitor-pass-1',
	});
	const login = async () =>
		(await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).json() as Promise<
			Record<string, any>
		>;
	const { token } = await login();
	const as = { authorization: `Bearer ${token}` };
	const code = () => {
		const row = db.prepare('SELECT totp_secret FROM visitors').get() as { totp_secret: string };
		return totp(Buffer.from(row.totp_secret, 'base64'), Math.floor(Date.now() / 30_000));
	};
	const enable = async () => {
		await post('/api/visitors/two-factor/setup', {}, as);
		return (
			(await (
				await post('/api/visitors/two-factor/enable', { code: code(), password: 'visitor-pass-1' }, as)
			).json()) as { backupCodes: string[] }
		).backupCodes;
	};
	return { app, db, post, as, asAdmin, login, code, enable, sent };
}

describe('two-factor login for visitors', () => {
	it('is set up with a code, hands out backup codes, and is turned off with a code', async () => {
		const { post, as, code, enable, app } = await setup();
		const set = (await (await post('/api/visitors/two-factor/setup', {}, as)).json()) as {
			secret: string;
			uri: string;
		};
		expect(set.uri).toContain('otpauth://totp/site.example.test:');
		expect(
			(await post('/api/visitors/two-factor/enable', { code: '000000', password: 'visitor-pass-1' }, as)).status,
		).toBe(400);
		const codes = (
			(await (
				await post('/api/visitors/two-factor/enable', { code: code(), password: 'visitor-pass-1' }, as)
			).json()) as { backupCodes: string[] }
		).backupCodes;
		expect(codes).toHaveLength(10);
		expect(await (await app.request('/api/visitors/two-factor', { headers: as })).json()).toMatchObject({
			enabled: true,
			backupCodes: 10,
		});
		expect((await post('/api/visitors/two-factor/setup', {}, as)).status).toBe(409);
		void enable;
		expect(
			(await post('/api/visitors/two-factor/disable', { code: codes[0], password: 'visitor-pass-1' }, as)).status,
		).toBe(204);
		expect(await (await app.request('/api/visitors/two-factor', { headers: as })).json()).toMatchObject({
			enabled: false,
		});
	});

	it('is turned on and off only with the password, which also ends the other sessions', async () => {
		const { post, login, as, code, app } = await setup();
		const second = { authorization: `Bearer ${(await login()).token}` };
		await post('/api/visitors/two-factor/setup', {}, as);
		expect((await post('/api/visitors/two-factor/enable', { code: code() }, as)).status).toBe(401);
		expect(
			(await post('/api/visitors/two-factor/enable', { code: code(), password: 'wrong-password' }, as)).status,
		).toBe(401);
		expect((await app.request('/api/visitors/two-factor', { headers: second })).status).toBe(200);
		const done = await post('/api/visitors/two-factor/enable', { code: code(), password: 'visitor-pass-1' }, as);
		expect(done.status).toBe(200);
		expect((await app.request('/api/visitors/two-factor', { headers: second })).status).toBe(401);
		expect((await app.request('/api/visitors/two-factor', { headers: as })).status).toBe(200);
		const [backup] = ((await done.json()) as { backupCodes: string[] }).backupCodes;
		expect((await post('/api/visitors/two-factor/disable', { code: backup }, as)).status).toBe(401);
		expect(
			(await post('/api/visitors/two-factor/disable', { code: backup, password: 'visitor-pass-1' }, as)).status,
		).toBe(204);
	});

	it('asks for the code after the password, and takes a code or a backup code once', async () => {
		const { post, login, code, enable } = await setup();
		const [backup] = await enable();
		const step = await login();
		expect(step).toMatchObject({ twoFactor: true, ticket: expect.any(String) });
		expect(step.token).toBeUndefined();
		expect((await post('/api/visitors/login/code', { ticket: step.ticket, code: '123456' })).status).toBe(401);
		// the code the app showed when two-factor was turned on was used up: wait for the next step by using a backup code
		const done = await post('/api/visitors/login/code', { ticket: step.ticket, code: backup });
		expect(done.status).toBe(200);
		expect(((await done.json()) as { token: string }).token).toMatch(/^bv_/);
		expect((await post('/api/visitors/login/code', { ticket: step.ticket, code: backup })).status).toBe(401);
		const again = await login();
		expect((await post('/api/visitors/login/code', { ticket: again.ticket, code: backup })).status).toBe(401);
		void code;
	});

	it('locks after five wrong codes, and the right password does not buy more guesses', async () => {
		const { post, login, enable } = await setup();
		await enable();
		const step = await login();
		for (let i = 0; i < 5; i++) await post('/api/visitors/login/code', { ticket: step.ticket, code: '000000' });
		expect((await post('/api/visitors/login/code', { ticket: step.ticket, code: '000000' })).status).toBe(429);
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(
			429,
		);
	});

	it('also stands in front of a sign-in link', async () => {
		const { post, enable, sent } = await setup();
		await enable();
		await post('/api/visitors/magic-link', { email: 'v@example.test' });
		await new Promise((resolve) => setImmediate(resolve));
		const token = decodeURIComponent(sent.at(-1)!.match(/t=([\w%-]+)/)![1]);
		const res = (await (await post('/api/visitors/magic-link/confirm', { token })).json()) as Record<string, unknown>;
		expect(res).toMatchObject({ twoFactor: true, ticket: expect.any(String) });
		expect(res.token).toBeUndefined();
	});

	it('can be turned off by an admin, and by no one else', async () => {
		const { app, db, enable, asAdmin, as, login } = await setup();
		await enable();
		const id = (db.prepare('SELECT id FROM visitors').get() as { id: string }).id;
		expect((await app.request(`/api/visitors/${id}/two-factor`, { method: 'DELETE', headers: as })).status).toBe(403);
		expect((await app.request(`/api/visitors/${id}/two-factor`, { method: 'DELETE', headers: asAdmin })).status).toBe(
			204,
		);
		expect(await login()).toMatchObject({ token: expect.any(String) });
	});
});
