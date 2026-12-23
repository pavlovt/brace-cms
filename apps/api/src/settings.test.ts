// The flags brace-cms applies itself: `emailFrom` and `siteUrl`, set from the admin without a deploy.
import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';

const config = defineConfig({
	url: 'https://cms.example.test',
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	auth: { magicLinks: true },
	collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
	flags: [{ key: 'banner', type: 'boolean', value: false, public: true }],
});

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

async function setup() {
	const sent: Message[] = [];
	const db = openDb(':memory:');
	const app = await createApp({ config, db, sendEmail: async (_smtp, message) => void sent.push(message) });
	apps.push(app);
	const call = (method: string, path: string, body?: unknown, token = '') =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const { token } = (await (
		await call('POST', '/api/auth/setup', { email: 'a@example.test', password: 'password123' })
	).json()) as { token: string };
	/** Asks for a password reset and returns the mail it sends. */
	const resetMail = async () => {
		await call('POST', '/api/auth/password-reset', { email: 'a@example.test' });
		await new Promise((resolve) => setImmediate(resolve));
		return sent.at(-1)!;
	};
	const set = (key: string, value: unknown, more: object = {}) =>
		call('POST', '/api/feature-flags?publish=1', { key, type: 'string', value, enabled: true, ...more }, token);
	return { call, token, resetMail, set, db };
}

describe('settings applied by brace-cms', () => {
	it('sends mail from the address and links to the site the admin set, and the config until then', async () => {
		const { resetMail, set } = await setup();
		const before = await resetMail();
		expect(before.from).toBe('cms@example.test');
		expect(before.text).toContain('https://cms.example.test/reset?token=');

		expect((await set('emailFrom', 'hello@example.test')).status).toBe(201);
		expect((await set('siteUrl', 'https://staging.example.test/')).status).toBe(201);
		const after = await resetMail();
		expect(after.from).toBe('hello@example.test');
		expect(after.text).toContain('https://staging.example.test/reset?token=');
	});

	it('ignores a setting that is switched off or not published', async () => {
		const { resetMail, call, token } = await setup();
		await call('POST', '/api/feature-flags?publish=1', { key: 'emailFrom', type: 'string', value: 'a@b.test' }, token);
		await call(
			'POST',
			'/api/feature-flags',
			{ key: 'siteUrl', type: 'string', value: 'https://x.test', enabled: true },
			token,
		);
		const mail = await resetMail();
		expect(mail.from).toBe('cms@example.test');
		expect(mail.text).toContain('https://cms.example.test/reset');
	});

	it('refuses values that are not an address, a web address, or a string', async () => {
		const { set } = await setup();
		for (const bad of ['not an address', 'a@b.test\r\nBcc: x@y.test', '<x>', 'a@b', 'Site <a@b.test>']) {
			expect((await set('emailFrom', bad)).status, bad).toBe(400);
		}
		for (const bad of [
			'cms.example.test',
			'javascript:alert(1)',
			'https://user:pw@x.test',
			'https://x.test/?a=1',
			'https://x.test/#a',
		]) {
			expect((await set('siteUrl', bad)).status, bad).toBe(400);
		}
		expect((await set('siteUrl', 5)).status).toBe(400);
		expect((await set('emailFrom', true, { type: 'boolean' })).status).toBe(400);
		// empty means unset
		expect((await set('siteUrl', '')).status).toBe(201);
	});

	it('does not use a value that was written around the API', async () => {
		const { resetMail, set, db } = await setup();
		await set('emailFrom', 'ok@example.test');
		db.prepare(
			"UPDATE entries SET published = json_set(published, '$.value', 'a@b.test\r\nBcc: evil@x.test') WHERE collection = 'feature-flags'",
		).run();
		expect((await resetMail()).from).toBe('cms@example.test');
	});

	it('keeps the settings out of GET /api/flags for everyone but those who manage flags, even when marked public', async () => {
		const { call, set, token } = await setup();
		await set('emailFrom', 'ok@example.test', { public: true });
		const anonymous = (await (await call('GET', '/api/flags')).json()) as { flags: Record<string, unknown> };
		expect(anonymous.flags).toEqual({ banner: false });
		const admin = (await (await call('GET', '/api/flags', undefined, token)).json()) as {
			flags: Record<string, unknown>;
		};
		expect(admin.flags.emailFrom).toBe('ok@example.test');
	});

	it('is checked in the config: a setting flag is a string', () => {
		expect(() =>
			defineConfig({ collections: [], flags: [{ key: 'emailFrom', type: 'boolean', value: true }] }),
		).toThrow(/emailFrom.*string/);
		expect(() => defineConfig({ collections: [], flags: [{ key: 'siteUrl', type: 'string', value: 'nope' }] })).toThrow(
			/siteUrl/,
		);
		expect(() =>
			defineConfig({ collections: [], flags: [{ key: 'siteUrl', type: 'string', value: 'https://a.test' }] }),
		).not.toThrow();
	});
});
