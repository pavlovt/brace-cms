// Sign in with Google, Microsoft, GitHub, Apple or an OIDC provider. The protocol itself (PKCE, state and nonce
// checks, ID token signatures) is done by `oauth4webapi`, an optional peer dependency loaded when a provider is
// configured; what is here is the table of providers, the flow's bookkeeping and matching an identity to a user.
import { createHash, createPrivateKey, randomBytes, randomUUID, sign } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthProvider, Config } from '@brace-cms/schema';
import { Hono, type Context } from 'hono';
import { note } from './audit.ts';
import { bearer, hashToken, type User } from './auth.ts';
import type { createTokens } from './tokens.ts';
import type { createVisitors } from './visitors.ts';

export type { AuthProvider };

/** Who the provider says the person is. */
export type Identity = { subject: string; email: string | null; emailVerified: boolean };

type Flow = { redirectUri: string; state: string; nonce: string; verifier: string };

/** What talks to the provider. `oauth4webapi` does it in production; tests pass a fake. */
export type OAuthClient = {
	authorizationUrl(provider: AuthProvider, flow: Flow & { challenge: string }): Promise<string>;
	/** Checks the provider's answer and trades the code for who signed in. Throws when anything is wrong. */
	complete(provider: AuthProvider, flow: Flow & { callbackUrl: URL }): Promise<Identity>;
};

const label: Record<AuthProvider['type'], string> = { google: 'Google', microsoft: 'Microsoft', github: 'GitHub', apple: 'Apple', oidc: 'Single sign-on' };

/** The issuer to discover the endpoints of, or null for GitHub, which has no discovery. */
export function issuerOf(provider: AuthProvider): string | null {
	switch (provider.type) {
		case 'google':
			return 'https://accounts.google.com';
		case 'microsoft':
			return `https://login.microsoftonline.com/${provider.tenant}/v2.0`;
		case 'apple':
			return 'https://appleid.apple.com';
		case 'oidc':
			return provider.issuer;
		default:
			return null;
	}
}

const scopes: Record<AuthProvider['type'], string> = {
	google: 'openid email profile',
	microsoft: 'openid email profile',
	apple: 'name email',
	oidc: 'openid email profile',
	github: 'read:user user:email',
};

/** What a provider is called on the login page. */
export const labelOf = (name: string, provider: AuthProvider) => ('label' in provider && provider.label) || label[provider.type] || name;

const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/** Apple's client secret is a short-lived JWT signed with the team's key (ES256), made here with node:crypto. */
export function appleClientSecret(provider: Extract<AuthProvider, { type: 'apple' }>, now = Date.now()): string {
	const iat = Math.floor(now / 1000);
	const head = b64(JSON.stringify({ alg: 'ES256', kid: provider.keyId }));
	const body = b64(JSON.stringify({ iss: provider.teamId, iat, exp: iat + 600, aud: 'https://appleid.apple.com', sub: provider.clientId }));
	const signature = sign('sha256', Buffer.from(`${head}.${body}`), { key: createPrivateKey(provider.privateKey), dsaEncoding: 'ieee-p1363' });
	return `${head}.${body}.${b64(signature)}`;
}

/** A name in a variable, so bundlers and TypeScript don't go looking for the package. */
const load = async () => {
	const name = 'oauth4webapi';
	try {
		return (await import(name)) as any;
	} catch {
		throw new Error('Sign in through a provider needs oauth4webapi: run `npm install oauth4webapi`');
	}
};

/** The client that uses `oauth4webapi`. Written against its documented API; not run against real providers. */
export function libraryClient(): OAuthClient {
	const github = {
		issuer: 'https://github.com',
		authorization_endpoint: 'https://github.com/login/oauth/authorize',
		token_endpoint: 'https://github.com/login/oauth/access_token',
	};
	const server = async (oauth: any, provider: AuthProvider) => {
		const issuer = issuerOf(provider);
		if (!issuer) return github;
		const response = await oauth.discoveryRequest(new URL(issuer), { algorithm: 'oidc' });
		return oauth.processDiscoveryResponse(new URL(issuer), response);
	};
	const secretOf = (provider: AuthProvider) => (provider.type === 'apple' ? appleClientSecret(provider) : (provider as { clientSecret: string }).clientSecret);
	return {
		async authorizationUrl(provider, flow) {
			const oauth = await load();
			const as = await server(oauth, provider);
			const url = new URL(as.authorization_endpoint);
			url.searchParams.set('client_id', provider.clientId);
			url.searchParams.set('redirect_uri', flow.redirectUri);
			url.searchParams.set('response_type', 'code');
			url.searchParams.set('scope', scopes[provider.type]);
			url.searchParams.set('state', flow.state);
			url.searchParams.set('code_challenge', flow.challenge);
			url.searchParams.set('code_challenge_method', 'S256');
			if (provider.type !== 'github') url.searchParams.set('nonce', flow.nonce);
			// Apple wants the answer posted when it is asked for the name or the email
			if (provider.type === 'apple') url.searchParams.set('response_mode', 'form_post');
			return url.href;
		},
		async complete(provider, flow) {
			const oauth = await load();
			const as = await server(oauth, provider);
			const client = { client_id: provider.clientId };
			const auth = oauth.ClientSecretPost(secretOf(provider));
			const params = oauth.validateAuthResponse(as, client, flow.callbackUrl, flow.state);
			const response = await oauth.authorizationCodeGrantRequest(as, client, auth, params, flow.redirectUri, flow.verifier);
			if (provider.type === 'github') {
				const result = await oauth.processAuthorizationCodeOAuth2Response(as, client, response);
				const headers = { authorization: `Bearer ${result.access_token}`, accept: 'application/json', 'user-agent': 'brace-cms' };
				const profile = (await (await fetch('https://api.github.com/user', { headers })).json()) as { id?: number };
				const emails = (await (await fetch('https://api.github.com/user/emails', { headers })).json()) as { email: string; primary: boolean; verified: boolean }[];
				const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : undefined;
				if (profile.id === undefined) throw new Error('GitHub gave no user');
				return { subject: String(profile.id), email: primary?.email ?? null, emailVerified: !!primary };
			}
			const result = await oauth.processAuthorizationCodeResponse(as, client, response, { expectedNonce: flow.nonce, requireIdToken: true });
			const claims = oauth.getValidatedIdTokenClaims(result);
			if (!claims) throw new Error('The provider gave no ID token');
			const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : null;
			return { subject: String(claims.sub), email, emailVerified: !!email && (claims.email_verified === true || claims.email_verified === 'true') };
		},
	};
}

type FlowRow = { provider: string; audience: string; code_verifier: string; nonce: string; binding_hash: string; owner_id: string | null; return_to: string | null };

/**
 * The routes of signing in through providers: `start` makes the flow and the address to send the browser to,
 * `finish` checks what came back. The flow is kept for 10 minutes, used once, and tied to the browser that
 * began it by a value the admin keeps in a cookie, so a link someone else started can't sign you in as them.
 */
export function createOAuth(
	db: DatabaseSync,
	{
		config,
		client = libraryClient(),
		sessionUser,
		signIn,
		tokens,
		visitors,
	}: {
		/** For visitors signing in through a provider; without these there is only the admin's sign-in. */
		tokens?: ReturnType<typeof createTokens>;
		visitors?: ReturnType<typeof createVisitors>;
		config: Config;
		client?: OAuthClient;
		/** The user of a session token, for linking a provider to one's own account. */
		sessionUser: (token: string) => User | undefined;
		/** Starts a session, or the code step of two-factor login. */
		signIn: (c: Context, user: User, via: string) => Response;
	},
) {
	const providers = config.auth?.providers ?? {};
	const defaultRole = config.auth?.defaultRole;
	const routes = new Hono();
	/** The routes of visitors, to be mounted at /api/visitors. */
	const visitorRoutes = new Hono();

	const insertFlow = db.prepare(
		'INSERT INTO auth_flows (state_hash, provider, audience, code_verifier, nonce, binding_hash, owner_id, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
	);
	const useFlow = db.prepare('DELETE FROM auth_flows WHERE state_hash = ? AND expires_at > ? RETURNING provider, audience, code_verifier, nonce, binding_hash, owner_id, return_to');
	const pruneFlows = db.prepare('DELETE FROM auth_flows WHERE expires_at <= ?');
	const identityOf = db.prepare('SELECT owner_id FROM identities WHERE provider = ? AND subject = ? AND owner = ?');
	const addIdentity = db.prepare('INSERT OR REPLACE INTO identities (provider, subject, owner, owner_id, email, created_at) VALUES (?, ?, ?, ?, ?, ?)');
	const userById = db.prepare('SELECT id, email, role FROM users WHERE id = ?');
	const userByEmail = db.prepare('SELECT id, email, role FROM users WHERE email = ?');
	const insertUser = db.prepare("INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, '', ?, ?)");
	const identitiesOf = db.prepare("SELECT provider, email, created_at FROM identities WHERE owner = 'user' AND owner_id = ? ORDER BY provider");
	const removeIdentity = db.prepare("DELETE FROM identities WHERE provider = ? AND owner = 'user' AND owner_id = ?");

	/** Where the provider sends the person back to: always made from the config. Apple's goes through the API, as it posts. */
	const redirectUri = (name: string, audience: 'user' | 'visitor' = 'user') =>
		audience === 'visitor'
			? `${config.url}/api/visitors/oauth/${name}/callback`
			: providers[name].type === 'apple'
				? `${config.url}/api/auth/oauth/${name}/callback`
				: `${config.url}/login/oauth/${name}/callback`;

	/** Makes a flow, kept for 10 minutes, and the address to send the browser to. The binding is for whoever keeps it for the browser. */
	const begin = async (name: string, audience: 'user' | 'visitor', owner: string | null, returnTo: string | null) => {
		const flow = {
			state: randomBytes(24).toString('base64url'),
			nonce: randomBytes(24).toString('base64url'),
			verifier: randomBytes(32).toString('base64url'),
		};
		const binding = randomBytes(24).toString('base64url');
		const now = Date.now();
		pruneFlows.run(new Date(now).toISOString());
		insertFlow.run(hashToken(flow.state), name, audience, flow.verifier, flow.nonce, hashToken(binding), owner, returnTo, new Date(now + 600_000).toISOString());
		const challenge = createHash('sha256').update(flow.verifier).digest('base64url');
		return { url: await client.authorizationUrl(providers[name], { ...flow, redirectUri: redirectUri(name, audience), challenge }), binding };
	};

	routes.post('/oauth/:provider/start', async (c) => {
		const name = c.req.param('provider');
		const provider = providers[name];
		if (!provider || !config.url) return c.json({ error: 'not_found' }, 404);
		const body = await c.req.json().catch(() => null);
		let owner: string | null = null;
		if (body?.link === true) {
			const token = bearer(c.req.header('authorization'));
			const user = token ? sessionUser(token) : undefined;
			if (!user) return c.json({ error: 'unauthorized' }, 401);
			owner = user.id;
		}
		try {
			return c.json(await begin(name, 'user', owner, null));
		} catch (e) {
			console.error('brace-cms: sign-in through a provider could not be started:', e);
			return c.json({ error: 'oauth_unavailable' }, 502);
		}
	});

	/** Apple posts its answer to the API; the browser is sent on to the admin, which holds the cookie. */
	routes.post('/oauth/:provider/callback', async (c) => {
		const name = c.req.param('provider');
		if (providers[name]?.type !== 'apple' || !config.url) return c.json({ error: 'not_found' }, 404);
		const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}));
		const target = new URL(`${config.url}/login/oauth/${name}/callback`);
		for (const key of ['code', 'state', 'error']) if (typeof form[key] === 'string') target.searchParams.set(key, form[key]);
		return c.redirect(target.href, 303);
	});

	routes.post('/oauth/:provider/finish', async (c) => {
		const name = c.req.param('provider');
		const provider = providers[name];
		if (!provider || !config.url) return c.json({ error: 'not_found' }, 404);
		const body = await c.req.json().catch(() => null);
		let callbackUrl: URL;
		try {
			callbackUrl = new URL(String(body?.callbackUrl));
		} catch {
			return c.json({ error: 'invalid' }, 400);
		}
		const state = callbackUrl.searchParams.get('state') ?? '';
		// used up here, so an answer works once, whatever happens next
		const flow = useFlow.get(hashToken(state), new Date().toISOString()) as FlowRow | undefined;
		const binding = typeof body?.binding === 'string' ? body.binding : '';
		if (!flow || flow.audience !== 'user' || flow.provider !== name || flow.binding_hash !== hashToken(binding)) return c.json({ error: 'oauth_failed' }, 400);
		let who: Identity;
		try {
			who = await client.complete(provider, { redirectUri: redirectUri(name), state, nonce: flow.nonce, verifier: flow.code_verifier, callbackUrl });
		} catch (e) {
			console.error(`brace-cms: sign-in through ${name} failed:`, e);
			return c.json({ error: 'oauth_failed' }, 400);
		}

		// linking to the account that began the flow
		if (flow.owner_id) {
			const owner = userById.get(flow.owner_id) as User | undefined;
			const taken = identityOf.get(name, who.subject, 'user') as { owner_id: string } | undefined;
			if (!owner || (taken && taken.owner_id !== owner.id)) return c.json({ error: 'oauth_failed' }, 400);
			addIdentity.run(name, who.subject, 'user', owner.id, who.email, new Date().toISOString());
			note(c, { action: 'auth.identity_linked', actor: owner.email, collection: 'users', entryId: owner.id, details: { provider: name } });
			return c.json({ linked: true });
		}

		// by the provider's own id first; by email only when the provider vouches for it
		let user = (() => {
			const known = identityOf.get(name, who.subject, 'user') as { owner_id: string } | undefined;
			return known ? (userById.get(known.owner_id) as User | undefined) : undefined;
		})();
		// Microsoft's email claim is whatever the account says, so it is proof only for a tenant you control
		const vouched = !!who.email && (who.emailVerified || (provider.type === 'microsoft' && !!provider.trustEmail));
		if (!user && who.email && vouched) user = userByEmail.get(who.email) as User | undefined;
		if (!user) {
			if (!defaultRole || !who.email || !vouched) {
				note(c, { action: 'auth.login_failed', actor: who.email ?? name, details: { provider: name, reason: 'no_account' }, always: true });
				return c.json({ error: 'no_account' }, 403);
			}
			user = { id: randomUUID(), email: who.email, role: defaultRole };
			insertUser.run(user.id, user.email, user.role, new Date().toISOString());
			note(c, { action: 'user.join', actor: user.email, collection: 'users', entryId: user.id, details: { role: user.role, provider: name } });
		}
		addIdentity.run(name, who.subject, 'user', user.id, who.email, new Date().toISOString());
		return signIn(c, user, name);
	});

	// Visitors. The flow runs through the API, whose address the provider is given, and the site gets the visitor
	// back as a one-time code on its own page, to be traded for a session by the site's server. The code only works
	// with the binding that `start` gave, which the site keeps for the browser, so a link someone else started
	// can't sign a visitor in as them.
	if (visitors?.enabled && tokens) {
		const allowedProviders = new Set(config.visitors?.providers ?? []);
		const returnOrigins = new Set(Object.values(config.visitors?.links ?? {}).map((t) => new URL(String(t).replace('{token}', 'x')).origin));

		visitorRoutes.post('/oauth/:provider/start', async (c) => {
			const name = c.req.param('provider');
			if (!allowedProviders.has(name) || !providers[name] || !config.url) return c.json({ error: 'not_found' }, 404);
			const body = await c.req.json().catch(() => null);
			let returnTo: URL | undefined;
			try {
				returnTo = new URL(String(body?.return));
			} catch {
				// refused below
			}
			// only to the sites the config names, so this can't send anyone anywhere
			if (!returnTo || !returnOrigins.has(returnTo.origin)) return c.json({ error: 'invalid', issues: { return: ['Must be a page of your site'] } }, 400);
			try {
				return c.json(await begin(name, 'visitor', null, returnTo.href));
			} catch (e) {
				console.error('brace-cms: sign-in through a provider could not be started:', e);
				return c.json({ error: 'oauth_unavailable' }, 502);
			}
		});

		const callback = async (c: Context, params: URLSearchParams) => {
			const name = c.req.param('provider') ?? '';
			const provider = providers[name];
			const state = params.get('state') ?? '';
			const flow = provider ? (useFlow.get(hashToken(state), new Date().toISOString()) as FlowRow | undefined) : undefined;
			if (!flow || flow.audience !== 'visitor' || flow.provider !== name || !flow.return_to) return c.json({ error: 'oauth_failed' }, 400);
			const back = new URL(flow.return_to);
			const fail = (error: string) => {
				back.searchParams.set('error', error);
				return c.redirect(back.href, 303);
			};
			const callbackUrl = new URL(redirectUri(name, 'visitor'));
			params.forEach((value, key) => callbackUrl.searchParams.set(key, value));
			let who: Identity;
			try {
				who = await client.complete(provider, { redirectUri: redirectUri(name, 'visitor'), state, nonce: flow.nonce, verifier: flow.code_verifier, callbackUrl });
			} catch (e) {
				console.error(`brace-cms: a visitor's sign-in through ${name} failed:`, e);
				return fail('oauth_failed');
			}
			const vouched = !!who.email && (who.emailVerified || (provider.type === 'microsoft' && !!provider.trustEmail));
			const id = visitors.signInWith(name, who, vouched);
			if (!id) return fail('no_account');
			back.searchParams.set('code', tokens.issue('exchange', 'visitor', id, who.email ?? '', flow.binding_hash));
			return c.redirect(back.href, 303);
		};
		visitorRoutes.get('/oauth/:provider/callback', (c) => callback(c, new URL(c.req.url).searchParams));
		// Apple posts its answer
		visitorRoutes.post('/oauth/:provider/callback', async (c) => {
			const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}));
			return callback(c, new URLSearchParams(Object.entries(form).filter((e): e is [string, string] => typeof e[1] === 'string')));
		});

		visitorRoutes.post('/oauth/exchange', async (c) => {
			const body = await c.req.json().catch(() => null);
			const used = tokens.consume(body?.code, 'exchange');
			if (!used || used.subject !== 'visitor' || used.extra !== hashToken(String(body?.binding ?? ''))) return c.json({ error: 'not_found' }, 404);
			const session = visitors.sessionFor(used.subject_id);
			return session ? c.json(session) : c.json({ error: 'not_found' }, 404);
		});
	}

	// the account page: which providers this user has linked
	routes.get('/identities', (c) => {
		const token = bearer(c.req.header('authorization'));
		const user = token ? sessionUser(token) : undefined;
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		return c.json(identitiesOf.all(user.id));
	});
	routes.delete('/identities/:provider', (c) => {
		const token = bearer(c.req.header('authorization'));
		const user = token ? sessionUser(token) : undefined;
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		// a user made by a provider has no password: the last provider is the only way in
		const hash = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as { password_hash: string };
		if (!hash.password_hash && (identitiesOf.all(user.id).length ?? 0) <= 1) return c.json({ error: 'last_sign_in' }, 409);
		removeIdentity.run(c.req.param('provider'), user.id);
		note(c, { action: 'auth.identity_unlinked', actor: user.email, collection: 'users', entryId: user.id, details: { provider: c.req.param('provider') } });
		return c.body(null, 204);
	});

	return {
		routes,
		visitorRoutes,
		/** For the login page. */
		list: () => Object.entries(providers).map(([name, provider]) => ({ name, label: labelOf(name, provider) })),
	};
}
