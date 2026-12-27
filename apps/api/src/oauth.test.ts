import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defineConfig, type AuthProvider } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { appleClientSecret, type Identity, type OAuthClient } from './oauth.ts';
import { verifyPassword } from './auth.ts';

const providers: Record<string, AuthProvider> = {
	google: { type: 'google', clientId: 'g', clientSecret: 's' },
	microsoft: { type: 'microsoft', clientId: 'm', clientSecret: 's', tenant: 'contoso.example' },
	trusting: { type: 'microsoft', clientId: 'm', clientSecret: 's', tenant: 'contoso.example', trustEmail: true },
};

/** A provider that says whoever the test says, after checking the answer carries the state it was given. */
function fakeProvider() {
	const state = {
		who: { subject: 'sub-1', email: 'a@example.test', emailVerified: true } as Identity,
		redirectUris: [] as string[],
		fail: false,
	};
	const client: OAuthClient = {
		async authorizationUrl(_provider, flow) {
			state.redirectUris.push(flow.redirectUri);
			return `https://idp.example.test/auth?state=${flow.state}&code_challenge=${flow.challenge}`;
		},
		async complete(_provider, flow) {
			if (state.fail || flow.callbackUrl.searchParams.get('state') !== flow.state || !flow.verifier)
				throw new Error('bad answer');
			return state.who;
		},
	};
	return { state, client };
}

async function setup(extra: { defaultRole?: string } = {}) {
	const fake = fakeProvider();
	const db = openDb(':memory:');
	const config = defineConfig({
		url: 'https://cms.example.test',
		auth: { providers, ...extra },
		collections: [],
	});
	const app = await createApp({ config, db, oauthClient: fake.client });
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
		});
	const res = await post('/api/auth/setup', { email: 'a@example.test', password: 'password123' });
	const { token } = (await res.json()) as { token: string };
	/** Starts a flow, and finishes it the way the provider would send the browser back. */
	const run = async (name = 'google', { binding, link }: { binding?: string; link?: string } = {}) => {
		const started = await post(
			`/api/auth/oauth/${name}/start`,
			{ link: !!link },
			link ? { authorization: `Bearer ${link}` } : {},
		);
		const { url, binding: given } = (await started.json()) as { url: string; binding: string };
		const state = new URL(url).searchParams.get('state')!;
		return post(`/api/auth/oauth/${name}/finish`, {
			callbackUrl: `https://cms.example.test/login/oauth/${name}/callback?code=c&state=${state}`,
			binding: binding ?? given,
		});
	};
	return { app, db, post, token, run, fake };
}

describe('sign in through a provider', () => {
	it('lists the providers for the login page, and sends people back to the address in the config', async () => {
		const { app, post, fake } = await setup();
		const status = (await (await app.request('/api/auth/status')).json()) as {
			providers: { name: string; label: string }[];
		};
		expect(status.providers.map((p) => p.name)).toEqual(['google', 'microsoft', 'trusting']);
		const started = (await (await post('/api/auth/oauth/google/start', {}, { host: 'evil.example' })).json()) as {
			url: string;
		};
		expect(started.url).toContain('code_challenge=');
		expect(fake.state.redirectUris).toEqual(['https://cms.example.test/login/oauth/google/callback']);
		expect((await post('/api/auth/oauth/nope/start', {})).status).toBe(404);
	});

	it('signs in an existing user by a verified email, then by the provider id alone', async () => {
		const { run, fake, db } = await setup();
		const first = await run();
		expect(first.status).toBe(200);
		expect(((await first.json()) as { user: { email: string } }).user.email).toBe('a@example.test');
		// the email changed at the provider: the id is what counts
		fake.state.who = { subject: 'sub-1', email: 'other@example.test', emailVerified: true };
		expect((await run()).status).toBe(200);
		expect(db.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 });
	});

	it('uses a flow once, and only from the browser that began it', async () => {
		const { run, post, db } = await setup();
		expect((await run('google', { binding: 'someone-elses' })).status).toBe(400);
		const started = (await (await post('/api/auth/oauth/google/start', {})).json()) as { url: string; binding: string };
		const state = new URL(started.url).searchParams.get('state')!;
		const answer = { callbackUrl: `https://cms.example.test/x?state=${state}`, binding: started.binding };
		expect((await post('/api/auth/oauth/google/finish', answer)).status).toBe(200);
		expect((await post('/api/auth/oauth/google/finish', answer)).status).toBe(400);
		const again = (await (await post('/api/auth/oauth/google/start', {})).json()) as { url: string; binding: string };
		db.prepare('UPDATE auth_flows SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
		const late = {
			callbackUrl: `https://cms.example.test/x?state=${new URL(again.url).searchParams.get('state')}`,
			binding: again.binding,
		};
		expect((await post('/api/auth/oauth/google/finish', late)).status).toBe(400);
	});

	it('refuses a failed answer from the provider, without saying why', async () => {
		const { run, fake } = await setup();
		fake.state.fail = true;
		const res = await run();
		expect([res.status, await res.json()]).toEqual([400, { error: 'oauth_failed' }]);
	});

	it('matches by email only when the provider says it is verified', async () => {
		const { run, fake } = await setup({ defaultRole: 'editor' });
		fake.state.who = { subject: 'x', email: 'a@example.test', emailVerified: false };
		expect((await run()).status).toBe(403);
	});

	it('refuses a new user unless there is a default role, and then makes one without a password', async () => {
		const closed = await setup();
		closed.fake.state.who = { subject: 'new', email: 'new@example.test', emailVerified: true };
		expect((await closed.run()).status).toBe(403);

		const open = await setup({ defaultRole: 'editor' });
		open.fake.state.who = { subject: 'new', email: 'new@example.test', emailVerified: true };
		const res = await open.run();
		expect(res.status).toBe(200);
		expect(((await res.json()) as { user: { role: string } }).user.role).toBe('editor');
		const row = open.db.prepare("SELECT password_hash FROM users WHERE email = 'new@example.test'").get() as {
			password_hash: string;
		};
		expect(row.password_hash).toBe('');
		expect(await verifyPassword('', row.password_hash)).toBe(false);
		expect((await open.post('/api/auth/login', { email: 'new@example.test', password: '' })).status).toBe(401);
	});

	it("takes Microsoft's email as proof only with trustEmail", async () => {
		const { run, fake } = await setup();
		fake.state.who = { subject: 'ms-1', email: 'a@example.test', emailVerified: false };
		expect((await run('microsoft')).status).toBe(403);
		expect((await run('trusting')).status).toBe(200);
	});

	it('still asks for the code of two-factor login', async () => {
		const { run, db } = await setup();
		db.prepare('UPDATE users SET totp_secret = ?, totp_enabled_at = ?').run('c2VjcmV0', new Date().toISOString());
		const body = (await (await run()).json()) as Record<string, unknown>;
		expect(body.twoFactor).toBe(true);
		expect(body.token).toBeUndefined();
	});

	it('links a provider to a signed-in user, lists it and unlinks it', async () => {
		const { app, run, token, fake } = await setup();
		fake.state.who = { subject: 'sub-9', email: 'unrelated@example.test', emailVerified: true };
		expect(await (await run('google', { link: token })).json()).toEqual({ linked: true });
		const as = { headers: { authorization: `Bearer ${token}` } };
		expect(
			((await (await app.request('/api/auth/identities', as)).json()) as { provider: string }[]).map((i) => i.provider),
		).toEqual(['google']);
		expect(
			(
				await app.request('/api/auth/identities/google', {
					method: 'DELETE',
					headers: { ...as.headers, 'content-type': 'application/json' },
					body: JSON.stringify({ password: 'password123' }),
				})
			).status,
		).toBe(204);
		expect(await (await app.request('/api/auth/identities', as)).json()).toEqual([]);
	});

	it('does not let the last provider of a user without a password go', async () => {
		const { app, run, fake } = await setup({ defaultRole: 'editor' });
		fake.state.who = { subject: 'new', email: 'new@example.test', emailVerified: true };
		const { token } = (await (await run()).json()) as { token: string };
		const res = await app.request('/api/auth/identities/google', {
			method: 'DELETE',
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(409);
	});

	it("passes Apple's posted answer on to the admin", async () => {
		const db = openDb(':memory:');
		const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
		const config = defineConfig({
			url: 'https://cms.example.test',
			auth: {
				providers: {
					apple: {
						type: 'apple',
						clientId: 'c',
						teamId: 't',
						keyId: 'k',
						privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
					},
				},
			},
			collections: [],
		});
		const app = await createApp({ config, db });
		const res = await app.request('/api/auth/oauth/apple/callback', {
			method: 'POST',
			body: new URLSearchParams({ code: 'c1', state: 's1' }),
		});
		expect([res.status, res.headers.get('location')]).toEqual([
			303,
			'https://cms.example.test/login/oauth/apple/callback?code=c1&state=s1',
		]);
	});
});

describe("Apple's client secret", () => {
	it('is a JWT signed with the team key', () => {
		const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
		const jwt = appleClientSecret(
			{
				type: 'apple',
				clientId: 'com.example.web',
				teamId: 'TEAM',
				keyId: 'KEY',
				privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
			},
			1_700_000_000_000,
		);
		const [head, body, signature] = jwt.split('.');
		expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY' });
		expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toEqual({
			iss: 'TEAM',
			iat: 1_700_000_000,
			exp: 1_700_000_600,
			aud: 'https://appleid.apple.com',
			sub: 'com.example.web',
		});
		expect(
			verify(
				'sha256',
				Buffer.from(`${head}.${body}`),
				{ key: publicKey, dsaEncoding: 'ieee-p1363' },
				Buffer.from(signature, 'base64url'),
			),
		).toBe(true);
	});
});

describe('provider settings', () => {
	it('are checked', () => {
		const bad = (providers: Record<string, unknown>, extra: object = {}) =>
			defineConfig({
				url: 'https://cms.example.test',
				collections: [],
				auth: { providers: providers as never },
				...extra,
			});
		expect(() => defineConfig({ collections: [], auth: { providers: { google: providers.google } } })).toThrow(
			'auth.providers needs url',
		);
		expect(() => bad({ google: { type: 'google', clientId: 'x' } })).toThrow('clientSecret is required');
		expect(() => bad({ m: { type: 'microsoft', clientId: 'x', clientSecret: 'y', tenant: 'common' } })).toThrow(
			'not "common"',
		);
		expect(() => bad({ o: { type: 'oidc', issuer: 'http://insecure', clientId: 'x', clientSecret: 'y' } })).toThrow(
			'https',
		);
		expect(() => bad({ Google: providers.google })).toThrow('lowercase');
		expect(() =>
			defineConfig({ url: 'https://cms.example.test', collections: [], auth: { defaultRole: 'boss' } }),
		).toThrow('is not a role');
	});
});
