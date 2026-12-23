import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { StoredPasskey, WebAuthn } from './passkeys.ts';

const config = defineConfig({
	auth: { passkeys: { rpId: 'cms.example.test', origins: ['https://cms.example.test'] } },
	collections: [],
});

/** A WebAuthn that accepts an answer whose `ok` is true, and a counter it is told, to test our bookkeeping. */
function fakeWebAuthn() {
	let n = 0;
	const seen: Record<string, unknown>[] = [];
	const webauthn: WebAuthn = {
		async registrationOptions(a) {
			seen.push(a);
			return { challenge: `reg-${++n}`, rp: { id: a.rpId }, excludeCredentials: a.exclude };
		},
		async verifyRegistration({ response }) {
			return response.ok
				? { id: response.id, publicKey: Buffer.from('key'), counter: 0, transports: ['internal'] }
				: null;
		},
		async authenticationOptions(a) {
			seen.push(a);
			return { challenge: `auth-${++n}`, rpId: a.rpId };
		},
		async verifyAuthentication({ response, passkey }: { response: any; passkey: StoredPasskey }) {
			return response.ok ? { counter: response.counter } : null;
		},
	};
	return { webauthn, seen };
}

/** What a browser sends back: the clientDataJSON holds the challenge it was given. */
const answer = (challenge: string, extra: Record<string, unknown>) => ({
	response: { clientDataJSON: Buffer.from(JSON.stringify({ challenge })).toString('base64url') },
	...extra,
});

async function setup() {
	const fake = fakeWebAuthn();
	const db = openDb(':memory:');
	const app = await createApp({ config, db, webauthn: fake.webauthn });
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
		});
	const { token } = (await (
		await post('/api/auth/setup', { email: 'a@example.test', password: 'password123' })
	).json()) as { token: string };
	const as = { authorization: `Bearer ${token}` };
	const register = async (id = 'cred-1', ok = true) => {
		const options = (await (await post('/api/auth/passkeys/options', {}, as)).json()) as { challenge: string };
		return post(
			'/api/auth/passkeys',
			{ response: answer(options.challenge, { id, ok }), name: 'Laptop', password: 'password123' },
			as,
		);
	};
	const login = async (id: string, extra: Record<string, unknown>) => {
		const options = (await (await post('/api/auth/passkey/options', {})).json()) as { challenge: string };
		return post('/api/auth/passkey/login', { response: answer(options.challenge, { id, ...extra }) });
	};
	return { app, db, post, as, token, register, login, fake };
}

describe('passkeys and the password', () => {
	it('are added only with the password', async () => {
		const { post, as, db } = await setup();
		const { challenge } = (await (await post('/api/auth/passkeys/options', {}, as)).json()) as { challenge: string };
		const body = (password?: string) => ({
			response: answer(challenge, { id: 'cred-9', ok: true }),
			name: 'Laptop',
			password,
		});
		expect((await post('/api/auth/passkeys', body(), as)).status).toBe(401);
		expect((await post('/api/auth/passkeys', body('wrong-password'), as)).status).toBe(401);
		expect(db.prepare('SELECT count(*) AS n FROM passkeys').get()).toEqual({ n: 0 });
		expect((await post('/api/auth/passkeys', body('password123'), as)).status).toBe(201);
	});
});

describe('removing a passkey', () => {
	it("needs the password, and ends the account's other sessions", async () => {
		const { app, post, as, register } = await setup();
		expect((await register()).status).toBe(201);
		const second = {
			authorization: `Bearer ${((await (await post('/api/auth/login', { email: 'a@example.test', password: 'password123' })).json()) as { token: string }).token}`,
		};
		const remove = (password?: string) =>
			app.request('/api/auth/passkeys/cred-1', {
				method: 'DELETE',
				headers: { ...as, 'content-type': 'application/json' },
				body: JSON.stringify({ password }),
			});
		expect((await remove()).status).toBe(401);
		expect((await remove('wrong-password')).status).toBe(401);
		expect((await app.request('/api/auth/me', { headers: second })).status).toBe(200);
		expect((await remove('password123')).status).toBe(204);
		expect((await app.request('/api/auth/me', { headers: second })).status).toBe(401);
		expect((await app.request('/api/auth/me', { headers: as })).status).toBe(200);
	});
});

describe('passkeys', () => {
	it('registers one, lists it and removes it, and takes the rp from the config', async () => {
		const { app, as, register, fake } = await setup();
		expect((await register()).status).toBe(201);
		expect(fake.seen[0]).toMatchObject({ rpId: 'cms.example.test' });
		const list = (await (await app.request('/api/auth/passkeys', { headers: as })).json()) as {
			credential_id: string;
			name: string;
		}[];
		expect(list).toMatchObject([{ credential_id: 'cred-1', name: 'Laptop' }]);
		expect(
			(
				await app.request('/api/auth/passkeys/cred-1', {
					method: 'DELETE',
					headers: { ...as, 'content-type': 'application/json' },
					body: JSON.stringify({ password: 'password123' }),
				})
			).status,
		).toBe(204);
		expect(await (await app.request('/api/auth/passkeys', { headers: as })).json()).toEqual([]);
	});

	it('needs a session to register, and a registration that checks out', async () => {
		const { post, register } = await setup();
		expect((await post('/api/auth/passkeys/options', {})).status).toBe(401);
		expect((await register('cred-1', false)).status).toBe(400);
	});

	it('uses a challenge once', async () => {
		const { post, as } = await setup();
		const options = (await (await post('/api/auth/passkeys/options', {}, as)).json()) as { challenge: string };
		const body = { response: answer(options.challenge, { id: 'c', ok: true }), password: 'password123' };
		expect((await post('/api/auth/passkeys', body, as)).status).toBe(201);
		expect(
			(await post('/api/auth/passkeys', { response: { ...body.response, id: 'd' }, password: 'password123' }, as))
				.status,
		).toBe(400);
	});

	it('signs in with one, without a password or a code', async () => {
		const { register, login, db } = await setup();
		await register();
		db.prepare('UPDATE users SET totp_secret = ?, totp_enabled_at = ?').run('c2VjcmV0', new Date().toISOString());
		const res = await login('cred-1', { ok: true, counter: 1 });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { token: string; user: { email: string } };
		expect([typeof body.token, body.user.email]).toEqual(['string', 'a@example.test']);
		expect(db.prepare('SELECT counter FROM passkeys').get()).toEqual({ counter: 1 });
	});

	it('refuses an unknown passkey, a failed check and a counter that goes back', async () => {
		const { register, login } = await setup();
		await register();
		expect((await login('nobody', { ok: true, counter: 1 })).status).toBe(401);
		expect((await login('cred-1', { ok: false })).status).toBe(401);
		expect((await login('cred-1', { ok: true, counter: 5 })).status).toBe(200);
		expect((await login('cred-1', { ok: true, counter: 5 })).status).toBe(401);
		expect((await login('cred-1', { ok: true, counter: 3 })).status).toBe(401);
	});

	it('does not take a sign-in challenge for a registration, or the other way', async () => {
		const { post, register, as } = await setup();
		await register();
		const options = (await (await post('/api/auth/passkey/options', {})).json()) as { challenge: string };
		const response = answer(options.challenge, { id: 'x', ok: true });
		expect((await post('/api/auth/passkeys', { response, password: 'password123' }, as)).status).toBe(400);
	});

	it('goes with the user, and is off without the config', async () => {
		const { register, db, app } = await setup();
		await register();
		db.exec('PRAGMA foreign_keys = ON');
		db.prepare('DELETE FROM users').run();
		expect(db.prepare('SELECT count(*) AS n FROM passkeys').get()).toEqual({ n: 0 });
		const off = await createApp({ config: defineConfig({ collections: [] }), db: openDb(':memory:') });
		expect((await off.request('/api/auth/passkey/options', { method: 'POST', body: '{}' })).status).toBe(404);
		expect(((await (await app.request('/api/auth/status')).json()) as { passkeys?: boolean }).passkeys).toBe(true);
	});

	it('limits the sign-in options per address', async () => {
		const { post } = await setup();
		let last = 0;
		for (let i = 0; i < 31; i++) last = (await post('/api/auth/passkey/options', {})).status;
		expect(last).toBe(429);
	});

	it('checks the settings', () => {
		const bad = (passkeys: object) => defineConfig({ collections: [], auth: { passkeys: passkeys as never } });
		expect(() => bad({ rpId: 'https://x', origins: ['https://x.test'] })).toThrow('rpId');
		expect(() => bad({ rpId: 'x.test', origins: [] })).toThrow('origins');
		expect(() => bad({ rpId: 'x.test', origins: ['https://x.test/admin'] })).toThrow('must be an origin');
	});
});

describe('a passkey as the second step', () => {
	/** Two-factor login is on, and the password step has handed out a ticket. */
	async function atCodeStep() {
		const s = await setup();
		await s.register();
		s.db.prepare('UPDATE users SET totp_secret = ?, totp_enabled_at = ?').run('c2VjcmV0', new Date().toISOString());
		const { ticket } = (await (
			await s.post('/api/auth/login', { email: 'a@example.test', password: 'password123' })
		).json()) as { ticket: string };
		const options = async (t = ticket) => s.post('/api/auth/passkey/second/options', { ticket: t });
		const finish = async (id: string, extra: Record<string, unknown> = { ok: true, counter: 1 }, t = ticket) => {
			const res = await options(t);
			const { challenge } = (await res.json()) as { challenge: string };
			return s.post('/api/auth/passkey/second', { ticket: t, response: answer(challenge, { id, ...extra }) });
		};
		return { ...s, ticket, options, finish };
	}

	it('answers the code step, for the passkeys of the user who gave the password', async () => {
		const { fake, finish, post, ticket } = await atCodeStep();
		const res = await finish('cred-1');
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ token: expect.any(String), user: { email: 'a@example.test' } });
		expect(fake.seen.at(-1)).toMatchObject({ allow: ['cred-1'] });
		// the ticket is used up
		expect((await post('/api/auth/login/code', { ticket, code: '000000' })).status).toBe(401);
	});

	it('refuses another user’s passkey, a login challenge, a wrong answer and an unknown ticket', async () => {
		const { db, finish, post, ticket } = await atCodeStep();
		db.prepare(
			"INSERT INTO users (id, email, password_hash, role, created_at) VALUES ('u2', 'b@example.test', 'x', 'editor', 'x')",
		).run();
		db.prepare(
			"INSERT INTO passkeys (credential_id, user_id, public_key, counter, name, created_at) VALUES ('cred-2', 'u2', 'k', 0, 'x', 'x')",
		).run();
		expect((await finish('cred-2')).status).toBe(401);
		expect((await finish('cred-1', { ok: false })).status).toBe(401);
		const login = (await (await post('/api/auth/passkey/options', {})).json()) as { challenge: string };
		const stolen = await post('/api/auth/passkey/second', {
			ticket,
			response: answer(login.challenge, { id: 'cred-1', ok: true, counter: 1 }),
		});
		expect(stolen.status).toBe(401);
		expect((await post('/api/auth/passkey/second/options', { ticket: 'nope' })).status).toBe(401);
		expect((await post('/api/auth/passkey/second', { ticket: 'nope', response: {} })).status).toBe(401);
		// the right one still works after those
		expect((await finish('cred-1')).status).toBe(200);
	});
});
