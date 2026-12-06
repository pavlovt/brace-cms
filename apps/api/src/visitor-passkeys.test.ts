import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { totp } from './auth.ts';
import { openDb } from './db.ts';
import type { StoredPasskey, WebAuthn } from './passkeys.ts';

const config = defineConfig({
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: {
		links: { verify: 'https://example.test/verify?t={token}', reset: 'https://example.test/reset?t={token}' },
		passkeys: { rpId: 'example.test', origins: ['https://www.example.test'] },
	},
	collections: [],
});

function fakeWebAuthn() {
	let n = 0;
	const seen: Record<string, unknown>[] = [];
	const webauthn: WebAuthn = {
		async registrationOptions(a) {
			seen.push(a);
			return { challenge: `reg-${++n}` };
		},
		async verifyRegistration({ response }) {
			return response.ok ? { id: response.id, publicKey: Buffer.from('key'), counter: 0, transports: [] } : null;
		},
		async authenticationOptions(a) {
			seen.push(a);
			return { challenge: `auth-${++n}` };
		},
		async verifyAuthentication({ response }: { response: any; passkey: StoredPasskey }) {
			return response.ok ? { counter: response.counter } : null;
		},
	};
	return { webauthn, seen };
}
const answer = (challenge: string, extra: Record<string, unknown>) => ({
	response: { clientDataJSON: Buffer.from(JSON.stringify({ challenge })).toString('base64url') },
	...extra,
});

async function setup() {
	const sent: string[] = [];
	const fake = fakeWebAuthn();
	const db = openDb(':memory:');
	const app = createApp({ config, db, webauthn: fake.webauthn, sendEmail: async (_smtp, message) => void sent.push(message.text) });
	const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
		app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
	await post('/api/auth/setup', { email: 'admin@example.test', password: 'password123' });
	await post('/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1' });
	await new Promise((resolve) => setImmediate(resolve));
	await post('/api/visitors/verify/confirm', { token: decodeURIComponent(sent[0].match(/t=([\w%-]+)/)![1]) });
	const login = async () => (await (await post('/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' })).json()) as Record<string, any>;
	const as = { authorization: `Bearer ${(await login()).token}` };
	const register = async (id = 'cred-1') => {
		const { challenge } = (await (await post('/api/visitors/passkeys/options', {}, as)).json()) as { challenge: string };
		return post('/api/visitors/passkeys', { response: answer(challenge, { id, ok: true }), name: 'Phone' }, as);
	};
	return { app, db, post, as, login, register, fake };
}

describe('passkeys for visitors', () => {
	it('registers, lists and removes one, for the domain of the site', async () => {
		const { app, as, register, fake } = await setup();
		expect((await register()).status).toBe(201);
		expect(fake.seen[0]).toMatchObject({ rpId: 'example.test' });
		const list = (await (await app.request('/api/visitors/passkeys', { headers: as })).json()) as { credential_id: string }[];
		expect(list).toMatchObject([{ credential_id: 'cred-1' }]);
		expect((await app.request('/api/visitors/passkeys/cred-1', { method: 'DELETE', headers: as })).status).toBe(204);
		expect(await (await app.request('/api/visitors/passkeys', { headers: as })).json()).toEqual([]);
	});

	it('needs the session of a visitor, not of an admin', async () => {
		const { post, db } = await setup();
		expect((await post('/api/visitors/passkeys/options')).status).toBe(401);
		const admin = (await (await post('/api/auth/login', { email: 'admin@example.test', password: 'password123' })).json()) as { token: string };
		expect((await post('/api/visitors/passkeys/options', {}, { authorization: `Bearer ${admin.token}` })).status).toBe(401);
		expect(db.prepare('SELECT count(*) AS n FROM passkeys').get()).toEqual({ n: 0 });
	});

	it('signs in with one, with no code even when two-factor login is on, and uses a challenge once', async () => {
		const { post, db, register } = await setup();
		await register();
		db.prepare('UPDATE visitors SET totp_secret = ?, totp_enabled_at = ?').run('c2VjcmV0', new Date().toISOString());
		const { challenge } = (await (await post('/api/visitors/passkey/options')).json()) as { challenge: string };
		const res = await post('/api/visitors/passkey/login', { response: answer(challenge, { id: 'cred-1', ok: true, counter: 1 }) });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { token: string }).token).toMatch(/^bv_/);
		expect((await post('/api/visitors/passkey/login', { response: answer(challenge, { id: 'cred-1', ok: true, counter: 2 }) })).status).toBe(401);
		const again = (await (await post('/api/visitors/passkey/options')).json()) as { challenge: string };
		expect((await post('/api/visitors/passkey/login', { response: answer(again.challenge, { id: 'cred-1', ok: false }) })).status).toBe(401);
	});

	it('answers the code step, and goes with the visitor', async () => {
		const { post, db, register, login } = await setup();
		await register();
		db.prepare('UPDATE visitors SET totp_secret = ?, totp_enabled_at = ?').run('c2VjcmV0', new Date().toISOString());
		const step = await login();
		expect(step.ticket).toEqual(expect.any(String));
		const { challenge } = (await (await post('/api/visitors/passkey/second/options', { ticket: step.ticket })).json()) as { challenge: string };
		const res = await post('/api/visitors/passkey/second', { ticket: step.ticket, response: answer(challenge, { id: 'cred-1', ok: true, counter: 1 }) });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { token: string }).token).toMatch(/^bv_/);
		// the ticket is used up
		const code = totp(Buffer.from('c2VjcmV0', 'base64'), Math.floor(Date.now() / 30_000));
		expect((await post('/api/visitors/login/code', { ticket: step.ticket, code })).status).toBe(401);
		db.prepare('DELETE FROM visitors').run();
		expect(db.prepare('SELECT count(*) AS n FROM visitor_passkeys').get()).toEqual({ n: 0 });
	});
});

describe('visitors.passkeys in the config', () => {
	const make = (passkeys: unknown) => defineConfig({ ...config, visitors: { ...config.visitors!, passkeys: passkeys as never } });
	it('takes the domain of the site and origins on it', () => {
		expect(() => make({ rpId: 'example.test', origins: ['https://example.test', 'https://app.example.test'] })).not.toThrow();
	});
	it('refuses an origin that is not on the domain, and one that is not an origin', () => {
		expect(() => make({ rpId: 'example.test', origins: ['https://other.test'] })).toThrow(/not on example.test/);
		expect(() => make({ rpId: 'example.test', origins: ['https://example.test/login'] })).toThrow(/must be an origin/);
		expect(() => make({ rpId: 'example.test', origins: [] })).toThrow(/must list/);
		expect(() => make({ rpId: 'not a domain', origins: ['https://example.test'] })).toThrow(/rpId/);
	});
});
