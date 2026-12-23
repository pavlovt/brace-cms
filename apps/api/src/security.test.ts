import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createBoundedLru, createLimiter, createSlidingLimiter } from './limits.ts';

// What the review of the login code found, as tests.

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
	const app = await createApp({ config, db, sendEmail: async (_s, message) => void sent.push(message.text) });
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
		});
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
		await post('/api/visitors/verify/confirm', { token: await lastToken(), password: 'visitor-pass-1' });
		for (let i = 0; i < 12; i++)
			expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(
				200,
			);
		const bad = [];
		for (let i = 0; i < 6; i++)
			bad.push((await post('/api/visitors/login', { email: 'v@example.test', password: 'wrong-pass-1' })).status);
		expect(bad).toEqual([401, 401, 401, 401, 401, 429]);
		// even the right password waits
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(
			429,
		);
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

describe('bounded LRU rate limiter', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('evicts the least recently used entry when capacity is reached', () => {
		const limit = createLimiter({ max: 2, windowMs: 60_000, capacity: 3 });
		limit.hit('a');
		limit.hit('b');
		limit.hit('c');
		// Refresh 'a' via hit so 'b' becomes LRU
		limit.hit('a');
		expect(limit.blocked('a')).toBeGreaterThan(0);
		// Inserting 'd' must evict 'b', keeping 'a', 'c', 'd'
		limit.hit('d');
		expect(limit.blocked('a')).toBeGreaterThan(0);
		// 'b' was evicted, so hitting it starts fresh (count 1 -> not blocked)
		limit.hit('b');
		expect(limit.blocked('b')).toBe(0);
	});

	it('refreshes LRU order on blocked() for locked keys so churn cannot evict a lock', () => {
		const limit = createLimiter({ max: 2, windowMs: 60_000, capacity: 3 });
		limit.hit('locked');
		limit.hit('locked');
		expect(limit.blocked('locked')).toBeGreaterThan(0);
		limit.hit('other1');
		limit.hit('other2');
		// Polling blocked('locked') refreshes its LRU position ahead of other1/other2
		expect(limit.blocked('locked')).toBeGreaterThan(0);
		// Inserting 'other3' must evict 'other1', NOT 'locked'
		limit.hit('other3');
		expect(limit.blocked('locked')).toBeGreaterThan(0);
	});

	it('keeps a locked key when other keys fill the store, without anyone asking about it', () => {
		const limit = createLimiter({ max: 2, windowMs: 60_000, capacity: 5 });
		limit.hit('victim');
		limit.hit('victim');
		for (let i = 0; i < 50; i++) limit.hit(`spray-${i}`);
		expect(limit.blocked('victim')).toBeGreaterThan(0);
	});

	it('cleans up expired entries in bounded batches without evicting active keys or failing on out-of-order LRU refreshes', () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000);
		const limit = createLimiter({ max: 2, windowMs: 1_000, capacity: 4 });
		// 'a' created at t=1000 (expires t=2000)
		limit.hit('a');
		limit.hit('a');
		vi.setSystemTime(1_500);
		// 'b', 'c', 'd' created at t=1500 (expire t=2500)
		limit.hit('b');
		limit.hit('c');
		limit.hit('d');
		// Refresh 'a' in LRU at t=1500 (still expires at t=2000!)
		expect(limit.blocked('a')).toBeGreaterThan(0);
		// Advance to t=2100: 'a' is now expired even though it was MRU in LRU; 'b','c','d' are active
		vi.setSystemTime(2_100);
		// Inserting 'e' without calling blocked('a') first must prune expired 'a' and keep 'b','c','d'
		limit.hit('e');
		expect(limit.blocked('a')).toBe(0);
		// 'b' (the oldest active key in LRU order) still has count=1 from t=1500, so 1 more hit blocks it
		limit.hit('b');
		expect(limit.blocked('b')).toBeGreaterThan(0);
	});

	it('scans full batch for out-of-order until timestamps at capacity', () => {
		const lru = createBoundedLru<{ until: number }>(4);
		// Put a long-lived entry first, followed by short-lived expired entries
		lru.set('long', { until: 10_000 }, 1_000);
		lru.set('exp1', { until: 1_500 }, 1_000);
		lru.set('exp2', { until: 1_500 }, 1_000);
		lru.set('active', { until: 10_000 }, 1_000);
		// At t=2000, 'exp1' and 'exp2' are behind 'long' in expiry order; set('new') must reap them
		lru.set('new', { until: 10_000 }, 2_000);
		expect(lru.get('long', 2_000)).toBeDefined();
		expect(lru.get('active', 2_000)).toBeDefined();
		expect(lru.get('new', 2_000)).toBeDefined();
		expect(lru.size).toBe(3);
	});

	it('keeps sliding-window rate limits bounded and retains locked keys', () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000);
		const limit = createSlidingLimiter({ max: 2, windowMs: 60_000, capacity: 3 });
		expect(limit.hit('locked')).toBe(0);
		expect(limit.hit('locked')).toBe(0);
		expect(limit.hit('locked')).toBeGreaterThan(0);
		limit.hit('k1');
		limit.hit('k2');
		// Probing 'locked' refreshes it in LRU
		expect(limit.hit('locked')).toBeGreaterThan(0);
		// 'k3' evicts 'k1', not 'locked'
		limit.hit('k3');
		expect(limit.hit('locked')).toBeGreaterThan(0);
	});

	it('caps memory and stays fast under >10k distinct keys', () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000);
		const limit = createLimiter({ max: 5, windowMs: 60_000 });
		limit.hit('k0');
		for (let i = 1; i <= 10_500; i++) {
			limit.hit(`k${i}`);
		}
		// k0 was evicted when capacity (10_000) was exceeded: 4 hits only reaches count=4 (< max=5), not blocked
		for (let i = 0; i < 4; i++) limit.hit('k0');
		expect(limit.blocked('k0')).toBe(0);
		// k10500 was retained (1 hit earlier + 4 hits = 5 -> blocked)
		for (let i = 0; i < 4; i++) limit.hit('k10500');
		expect(limit.blocked('k10500')).toBeGreaterThan(0);
	});
});

describe("someone who signs up with another person's email", () => {
	it("doesn't keep the account when the owner proves the email by a sign-in link", async () => {
		const { post, lastToken } = await setup();
		// the attacker signs up with the victim's address and a password they know
		await post('/api/visitors/signup', { email: 'victim@example.test', password: 'attackers-pass-1' });
		// the owner asks for a sign-in link instead, and uses it
		await post('/api/visitors/magic-link', { email: 'victim@example.test' });
		const link = await lastToken();
		expect((await post('/api/visitors/magic-link/confirm', { token: link })).status).toBe(200);
		// the attacker's password no longer works
		expect(
			(await post('/api/visitors/login', { email: 'victim@example.test', password: 'attackers-pass-1' })).status,
		).toBe(401);
	});

	it("doesn't keep the account when the owner proves the email through a provider", async () => {
		const { db } = await setup();
		const { createVisitors } = await import('./visitors.ts');
		const { createTokens } = await import('./tokens.ts');
		const visitors = createVisitors(db, { config, tokens: createTokens(db), send: () => {}, isAdmin: () => false });
		db.prepare(
			"INSERT INTO visitors (id, email, password_hash, created_at) VALUES ('v1', 'victim@example.test', 'scrypt$x$y', ?)",
		).run(new Date().toISOString());
		expect(visitors.signInWith('google', { subject: 'g', email: 'victim@example.test' }, true)).toBe('v1');
		expect(
			db.prepare("SELECT password_hash, email_verified_at IS NOT NULL AS verified FROM visitors WHERE id = 'v1'").get(),
		).toEqual({ password_hash: '', verified: 1 });
	});

	it('keeps the password of an account whose email was already proved', async () => {
		const { db } = await setup();
		const { createVisitors } = await import('./visitors.ts');
		const { createTokens } = await import('./tokens.ts');
		const visitors = createVisitors(db, { config, tokens: createTokens(db), send: () => {}, isAdmin: () => false });
		db.prepare(
			"INSERT INTO visitors (id, email, password_hash, email_verified_at, created_at) VALUES ('v1', 'a@example.test', 'scrypt$x$y', ?, ?)",
		).run(new Date().toISOString(), new Date().toISOString());
		visitors.signInWith('google', { subject: 'g', email: 'a@example.test' }, true);
		expect((db.prepare('SELECT password_hash FROM visitors').get() as { password_hash: string }).password_hash).toBe(
			'scrypt$x$y',
		);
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
		const app = await createApp({ config: gatedConfig, db });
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
