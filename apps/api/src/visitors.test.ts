import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';

const config = defineConfig({
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: {
		fields: [{ name: 'name', type: 'text', required: true, maxLength: 40 }],
		links: {
			verify: 'https://site.example.test/verify?t={token}',
			reset: 'https://site.example.test/reset?t={token}',
			magic: 'https://site.example.test/in?t={token}',
		},
	},
	collections: [
		{ slug: 'posts', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] },
		{
			slug: 'members',
			access: { read: ({ user, visitor }) => !!user || !!visitor?.verified },
			fields: [{ name: 'title', type: 'text' }],
		},
	],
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
	const { token: admin } = (await (
		await post('/api/auth/setup', { email: 'admin@example.test', password: 'password123' })
	).json()) as { token: string };
	const as = { authorization: `Bearer ${admin}` };
	await post('/api/members?publish=1', { title: 'Secret' }, as);
	const wait = () => new Promise((resolve) => setImmediate(resolve));
	/** The token in the last email sent. */
	const lastToken = async () => {
		await wait();
		return decodeURIComponent(sent.at(-1)?.text.match(/t=([\w%-]+)/)?.[1] ?? '');
	};
	const signUp = async (email = 'v@example.test') => {
		const res = await post('/api/visitors/signup', { email, password: 'visitor-pass-1', profile: { name: 'Vera' } });
		return { res, token: await lastToken() };
	};
	/** A verified visitor, signed in. */
	const member = async (email = 'v@example.test') => {
		const { token } = await signUp(email);
		await post('/api/visitors/verify/confirm', { token, password: 'visitor-pass-1' });
		const login = (await (await post('/api/visitors/login', { email, password: 'visitor-pass-1' })).json()) as {
			token: string;
		};
		return { token: login.token, as: { authorization: `Bearer ${login.token}` } };
	};
	return { app, db, post, as, sent, signUp, member, lastToken, wait };
}

describe('visitor accounts', () => {
	it('answers a sign-up the same for a new and an existing address', async () => {
		const { signUp, post, sent, wait } = await setup();
		const first = await signUp();
		const again = await post('/api/visitors/signup', {
			email: 'v@example.test',
			password: 'other-pass-22',
			profile: { name: 'Vera' },
		});
		expect([again.status, await again.json()]).toEqual([first.res.status, await first.res.json()]);
		await wait();
		expect(sent.map((m) => m.subject)).toEqual(['Confirm your email', 'You already have an account']);
	});

	it('checks the profile and the password, and sign-up can be closed', async () => {
		const { post } = await setup();
		expect(
			(await post('/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1', profile: {} })).status,
		).toBe(400);
		expect(
			(await post('/api/visitors/signup', { email: 'v@example.test', password: 'short', profile: { name: 'V' } }))
				.status,
		).toBe(400);
		const closed = await setup({
			config: defineConfig({ ...config, visitors: { ...config.visitors!, signup: false } }),
		});
		expect(
			(
				await closed.post('/api/visitors/signup', {
					email: 'v@example.test',
					password: 'visitor-pass-1',
					profile: { name: 'V' },
				})
			).status,
		).toBe(403);
	});

	it('refuses a login until the email is verified, and says so only to someone with the password', async () => {
		const { signUp, post } = await setup();
		const { token } = await signUp();
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'wrong-password' })).status).toBe(
			401,
		);
		expect(
			(await post('/api/visitors/login', { email: 'nobody@example.test', password: 'visitor-pass-1' })).status,
		).toBe(401);
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(
			403,
		);
		const confirm = { token, password: 'visitor-pass-1' };
		expect((await post('/api/visitors/verify/confirm', confirm)).status).toBe(200);
		expect((await post('/api/visitors/verify/confirm', confirm)).status).toBe(404);
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(
			200,
		);
	});

	it('confirms an email only with the password of the sign-up, which a wrong try does not use up', async () => {
		const { signUp, post } = await setup();
		const { token } = await signUp();
		const confirm = async (password?: string) =>
			(await post('/api/visitors/verify/confirm', { token, password })).status;
		expect(await confirm()).toBe(400);
		expect(await confirm('wrong-password')).toBe(401);
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).status).toBe(
			403,
		);
		expect(await confirm('visitor-pass-1')).toBe(200);
		expect((await post('/api/visitors/verify/confirm', { token: 'nope', password: 'visitor-pass-1' })).status).toBe(
			404,
		);
	});

	it('leaves an account that someone else made for an address unusable, until its owner resets it', async () => {
		const { post, signUp, lastToken } = await setup();
		// signed up by a stranger, with their own password; the owner gets the link
		const { token } = await signUp('owner@example.test');
		expect((await post('/api/visitors/verify/confirm', { token, password: 'a-guess-123' })).status).toBe(401);
		const login = async (password: string) =>
			(await post('/api/visitors/login', { email: 'owner@example.test', password })).status;
		expect(await login('visitor-pass-1')).toBe(403);
		await post('/api/visitors/password-reset', { email: 'owner@example.test' });
		const reset = await lastToken();
		await post('/api/visitors/password-reset/confirm', { token: reset, password: 'owners-own-pass' });
		expect([await login('visitor-pass-1'), await login('owners-own-pass')]).toEqual([401, 200]);
	});

	it('limits the guesses at the password of a confirmation', async () => {
		const { signUp, post } = await setup();
		const { token } = await signUp();
		const confirm = async (password: string) =>
			(await post('/api/visitors/verify/confirm', { token, password })).status;
		for (let i = 0; i < 5; i++) expect(await confirm('wrong-password')).toBe(401);
		expect(await confirm('visitor-pass-1')).toBe(429);
	});

	it('lets a read rule name them, and keeps everyone else out', async () => {
		const { app, member } = await setup();
		expect((await app.request('/api/members')).status).toBe(401);
		const { as } = await member();
		const res = await app.request('/api/members', { headers: as });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { docs: unknown[] }).docs).toHaveLength(1);
		// public collections stay public for them
		expect((await app.request('/api/posts', { headers: as })).status).toBe(200);
	});

	it('are searched among all accounts, not only the newest 500', async () => {
		const { app, db, as } = await setup();
		const add = db.prepare(
			`INSERT INTO visitors (id, email, password_hash, profile, created_at) VALUES (?, ?, 'x', '{}', ?)`,
		);
		add.run('old', 'first@example.test', '2020-01-01T00:00:00.000Z');
		for (let i = 0; i < 500; i++) add.run(`v${i}`, `v${i}@example.test`, '2025-01-01T00:00:00.000Z');
		const found = async (query: string) =>
			(await (await app.request(`/api/visitors${query}`, { headers: as })).json()) as { email: string }[];
		expect((await found('?search=FIRST@')).map((v) => v.email)).toEqual(['first@example.test']);
		expect(await found('')).toHaveLength(500);
	});

	it('is not a user: no admin routes, no writes, no admin session', async () => {
		const { app, member, post } = await setup();
		const { as } = await member();
		expect((await app.request('/api/users', { headers: as })).status).toBe(403);
		expect((await app.request('/api/visitors', { headers: as })).status).toBe(403);
		expect((await post('/api/posts', { title: 'x' }, as)).status).toBe(403);
		expect((await post('/api/members', { title: 'x' }, as)).status).toBe(403);
		expect((await app.request('/api/auth/me', { headers: as })).status).toBe(401);
	});

	it('shows and updates the profile, which is checked', async () => {
		const { app, member } = await setup();
		const { as } = await member();
		expect(await (await app.request('/api/visitors/me', { headers: as })).json()).toMatchObject({
			email: 'v@example.test',
			verified: true,
			profile: { name: 'Vera' },
		});
		const patch = (profile: unknown) =>
			app.request('/api/visitors/me', {
				method: 'PATCH',
				headers: { ...as, 'content-type': 'application/json' },
				body: JSON.stringify({ profile }),
			});
		expect((await patch({ name: 'Vera V.' })).status).toBe(200);
		expect((await patch({ name: 'x'.repeat(50) })).status).toBe(400);
		expect(
			((await (await app.request('/api/visitors/me', { headers: as })).json()) as { profile: { name: string } }).profile
				.name,
		).toBe('Vera V.');
	});

	it('ends the other sessions when the password changes', async () => {
		const { app, post, member } = await setup();
		const first = await member();
		const second = (await (
			await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })
		).json()) as { token: string };
		const changed = await post(
			'/api/visitors/password',
			{ current: 'visitor-pass-1', password: 'new-password-2' },
			first.as,
		);
		expect(changed.status).toBe(200);
		expect((await app.request('/api/visitors/me', { headers: first.as })).status).toBe(200);
		expect(
			(await app.request('/api/visitors/me', { headers: { authorization: `Bearer ${second.token}` } })).status,
		).toBe(401);
		expect(
			(await post('/api/visitors/password', { current: 'visitor-pass-1', password: 'new-password-3' }, first.as))
				.status,
		).toBe(401);
	});

	it('resets a password and signs in by a link, once, from the links of the config', async () => {
		const { post, member, lastToken, sent, app } = await setup();
		await member();
		await post('/api/visitors/password-reset', { email: 'v@example.test' });
		expect(sent.at(-1)!.text).toContain('https://site.example.test/reset?t=');
		const reset = await lastToken();
		expect(
			(await post('/api/visitors/password-reset/confirm', { token: reset, password: 'reset-password-1' })).status,
		).toBe(200);
		expect(
			(await post('/api/visitors/password-reset/confirm', { token: reset, password: 'reset-password-2' })).status,
		).toBe(404);
		expect((await post('/api/visitors/login', { email: 'v@example.test', password: 'reset-password-1' })).status).toBe(
			200,
		);
		await post('/api/visitors/magic-link', { email: 'v@example.test' });
		const magic = await lastToken();
		// a link of another kind doesn't work
		expect(
			(await post('/api/visitors/password-reset/confirm', { token: magic, password: 'reset-password-3' })).status,
		).toBe(404);
		const signedIn = (await (await post('/api/visitors/magic-link/confirm', { token: magic })).json()) as {
			token: string;
		};
		expect(signedIn.token.startsWith('bv_')).toBe(true);
		expect(
			(await app.request('/api/visitors/me', { headers: { authorization: `Bearer ${signedIn.token}` } })).status,
		).toBe(200);
		// an unknown address gets the same answer and no email
		const before = sent.length;
		expect((await post('/api/visitors/password-reset', { email: 'nobody@example.test' })).status).toBe(202);
		expect(sent.length).toBe(before);
	});

	it('lets an admin list, disable and delete visitors, and a disabled one is out at once', async () => {
		const { app, as: admin, member } = await setup();
		const { as } = await member();
		const list = (await (await app.request('/api/visitors', { headers: admin })).json()) as {
			id: string;
			email: string;
		}[];
		expect(list.map((v) => v.email)).toEqual(['v@example.test']);
		const id = list[0].id;
		const send = (method: string, body?: object) =>
			app.request(`/api/visitors/${id}`, {
				method,
				headers: { ...admin, 'content-type': 'application/json' },
				body: body && JSON.stringify(body),
			});
		expect((await send('PATCH', { disabled: true })).status).toBe(200);
		expect((await app.request('/api/visitors/me', { headers: as })).status).toBe(401);
		expect((await send('DELETE')).status).toBe(204);
		expect(await (await app.request('/api/visitors', { headers: admin })).json()).toEqual([]);
	});

	it('limits login attempts', async () => {
		const { post } = await setup();
		let last = 0;
		for (let i = 0; i < 6; i++)
			last = (await post('/api/visitors/login', { email: 'v@example.test', password: 'nope-nope-1' })).status;
		expect(last).toBe(429);
	});

	it('checks the settings, and reserves the slug', () => {
		const email = { from: 'a@example.test', smtp: { host: 'h', port: 25 } };
		const links = { verify: 'https://s.test/v?t={token}', reset: 'https://s.test/r?t={token}' };
		expect(() => defineConfig({ collections: [], visitors: { links } })).toThrow('visitors needs email');
		expect(() =>
			defineConfig({ collections: [], email, visitors: { links: { ...links, reset: 'https://s.test/r' } } }),
		).toThrow('containing {token}');
		expect(() =>
			defineConfig({ collections: [{ slug: 'visitors', fields: [{ name: 't', type: 'text' }] }] }),
		).toThrow();
	});

	it('forgets a visitor completely or not at all', async () => {
		const { db, member } = await setup();
		await member();
		const { createVisitors } = await import('./visitors.ts');
		const { createTokens } = await import('./tokens.ts');
		const visitors = createVisitors(db, { config, tokens: createTokens(db), send: () => {}, isAdmin: () => false });
		const id = (db.prepare('SELECT id FROM visitors').get() as { id: string }).id;
		const rows = () =>
			['visitors', 'visitor_sessions'].map(
				(t) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n,
			);
		expect(rows()).toEqual([1, 1]);
		// the last statement fails, so the sessions must stay
		db.exec("CREATE TRIGGER boom BEFORE DELETE ON visitors BEGIN SELECT RAISE(ABORT, 'boom'); END");
		expect(() => visitors.forget(id)).toThrow('boom');
		expect(rows()).toEqual([1, 1]);
		db.exec('DROP TRIGGER boom');
		visitors.forget(id);
		expect(rows()).toEqual([0, 0]);
	});
});
