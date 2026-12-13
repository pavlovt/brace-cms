import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createLimiter } from './limits.ts';

// What the review of the login code found, as tests.

const config = defineConfig({
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: { links: { verify: 'https://site.example.test/verify?t={token}', reset: 'https://site.example.test/reset?t={token}', magic: 'https://site.example.test/in?t={token}' } },
	collections: [],
});

async function setup() {
	const sent: string[] = [];
	const db = openDb(':memory:');
	const app = createApp({ config, db, sendEmail: async (_s, message) => void sent.push(message.text) });
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
	const lastToken = async () => {
		await new Promise((resolve) => setImmediate(resolve));
		return decodeURIComponent(sent.at(-1)!.match(/t=([\w%-]+)/)![1]);
	};
	return { app, db, post, lastToken };
}

describe('the login limits count failures, not logins', () => {
	it('lets a visitor sign in again and again, and stops guessing', async () => {
		const { post, lastToken } = await setup();
		await post('/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1' });
		await post('/api/visitors/verify/confirm', { token: await lastToken() });
		for (let i = 0; i < 12; i++) expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(200);
		const bad = [];
		for (let i = 0; i < 6; i++) bad.push((await post('/api/visitors/login', { email: 'v@example.test', password: 'wrong-pass-1' })).status);
		expect(bad).toEqual([401, 401, 401, 401, 401, 429]);
		// even the right password waits
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(429);
	});

	it('has a limiter that counts only what it is told to', () => {
		const limit = createLimiter({ max: 2, windowMs: 1000 });
		expect([limit.blocked('a'), limit.blocked('a')]).toEqual([0, 0]);
		limit.hit('a');
		limit.hit('a');
		expect(limit.blocked('a')).toBeGreaterThan(0);
		limit.clear('a');
		expect(limit.blocked('a')).toBe(0);
	});
});

describe('someone who signs up with another person\'s email', () => {
	it("doesn't keep the account when the owner proves the email by a sign-in link", async () => {
		const { post, lastToken } = await setup();
		// the attacker signs up with the victim's address and a password they know
		await post('/api/visitors/signup', { email: 'victim@example.test', password: 'attackers-pass-1' });
		// the owner asks for a sign-in link instead, and uses it
		await post('/api/visitors/magic-link', { email: 'victim@example.test' });
		const link = await lastToken();
		expect((await post('/api/visitors/magic-link/confirm', { token: link })).status).toBe(200);
		// the attacker's password no longer works
		expect((await post('/api/visitors/login', { email: 'victim@example.test', password: 'attackers-pass-1' })).status).toBe(401);
	});

	it("doesn't keep the account when the owner proves the email through a provider", async () => {
		const { db } = await setup();
		const { createVisitors } = await import('./visitors.ts');
		const { createTokens } = await import('./tokens.ts');
		const visitors = createVisitors(db, { config, tokens: createTokens(db), send: () => {}, isAdmin: () => false });
		db.prepare("INSERT INTO visitors (id, email, password_hash, created_at) VALUES ('v1', 'victim@example.test', 'scrypt$x$y', ?)").run(new Date().toISOString());
		expect(visitors.signInWith('google', { subject: 'g', email: 'victim@example.test' }, true)).toBe('v1');
		expect(db.prepare("SELECT password_hash, email_verified_at IS NOT NULL AS verified FROM visitors WHERE id = 'v1'").get()).toEqual({ password_hash: '', verified: 1 });
	});

	it('keeps the password of an account whose email was already proved', async () => {
		const { db } = await setup();
		const { createVisitors } = await import('./visitors.ts');
		const { createTokens } = await import('./tokens.ts');
		const visitors = createVisitors(db, { config, tokens: createTokens(db), send: () => {}, isAdmin: () => false });
		db.prepare("INSERT INTO visitors (id, email, password_hash, email_verified_at, created_at) VALUES ('v1', 'a@example.test', 'scrypt$x$y', ?, ?)").run(new Date().toISOString(), new Date().toISOString());
		visitors.signInWith('google', { subject: 'g', email: 'a@example.test' }, true);
		expect((db.prepare('SELECT password_hash FROM visitors').get() as { password_hash: string }).password_hash).toBe('scrypt$x$y');
	});
});

describe('query sort and q respect field read access and reject prototype keys', () => {
	it('rejects prototype keys in sort, blocks sort on read-restricted fields, and ignores q on read-restricted title fields', async () => {
		const gatedConfig = defineConfig({
			collections: [
				{
					slug: 'items',
					useAsTitle: 'secretTitle',
					access: { read: 'public' },
					fields: [
						{ name: 'secretTitle', type: 'text', required: true, access: { read: ({ user }) => !!user } },
						{ name: 'secretNote', type: 'text', access: { read: ({ user }) => !!user } },
						{ name: 'publicName', type: 'text' },
					],
				},
			],
		});
		const db = openDb(':memory:');
		const app = createApp({ config: gatedConfig, db });
		const setupRes = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'admin@example.test', password: 'correct horse' }),
		});
		const token = (await setupRes.json()).token as string;
		const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
		await app.request('/api/items?publish=1', {
			method: 'POST',
			headers: auth,
			body: JSON.stringify({ secretTitle: 'Alpha Secret', secretNote: 'top-secret-a', publicName: 'One' }),
		});
		await app.request('/api/items?publish=1', {
			method: 'POST',
			headers: auth,
			body: JSON.stringify({ secretTitle: 'Beta Secret', secretNote: 'top-secret-b', publicName: 'Two' }),
		});

		// Prototype keys in sort must answer 400, not 500 SQL error
		for (const bad of ['constructor', '-constructor', 'toString', '__proto__']) {
			const res = await app.request(`/api/items?sort=${encodeURIComponent(bad)}`);
			expect(res.status, bad).toBe(400);
		}

		// Sorting on a field with access.read must answer 400 (even with descending -)
		for (const restricted of ['secretNote', '-secretNote', 'secretTitle']) {
			const res = await app.request(`/api/items?sort=${encodeURIComponent(restricted)}`);
			expect(res.status, restricted).toBe(400);
		}

		// ?q= must not filter when useAsTitle has access.read (so it can't be used as an oracle)
		const qRes = await app.request('/api/items?q=Alpha');
		expect(qRes.status).toBe(200);
		const qBody = await qRes.json();
		expect(qBody.total).toBe(2);
	});
});
