// Passkeys (WebAuthn). The binary formats and signatures are checked by `@simplewebauthn/server`, an optional peer
// dependency loaded when `auth.passkeys` or `visitors.passkeys` is set; what is here is the bookkeeping: challenges, stored credentials,
// and which user or visitor a passkey signs in.
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { note } from './audit.ts';
import { bearer, hashToken } from './auth.ts';
import { createLimiter } from './limits.ts';

export type StoredPasskey = { id: string; publicKey: Buffer; counter: number; transports: string[] };

/** What talks WebAuthn. `@simplewebauthn/server` does in production; tests pass a fake. */
export type WebAuthn = {
	/** Options for the browser to make a new passkey, as JSON. */
	registrationOptions(a: { rpId: string; rpName: string; userId: string; userName: string; exclude: string[] }): Promise<Record<string, any>>;
	/** The new passkey, or null when the browser's answer doesn't check out. */
	verifyRegistration(a: { response: any; challenge: string; origins: string[]; rpId: string }): Promise<Omit<StoredPasskey, 'transports'> & { transports: string[] } | null>;
	/** Options to sign in. No credentials listed: the browser offers the passkeys it has for the site. */
	authenticationOptions(a: { rpId: string; allow?: string[] }): Promise<Record<string, any>>;
	/** The new counter, or null when the answer doesn't check out. */
	verifyAuthentication(a: { response: any; challenge: string; origins: string[]; rpId: string; passkey: StoredPasskey }): Promise<{ counter: number } | null>;
};

const load = async () => {
	const name = '@simplewebauthn/server';
	try {
		return (await import(name)) as any;
	} catch {
		throw new Error('Passkeys need @simplewebauthn/server: run `npm install @simplewebauthn/server`');
	}
};

/** The client that uses `@simplewebauthn/server`. Written against its documented API; not run with real authenticators. */
export function libraryWebAuthn(): WebAuthn {
	return {
		async registrationOptions({ rpId, rpName, userId, userName, exclude }) {
			const lib = await load();
			return lib.generateRegistrationOptions({
				rpName,
				rpID: rpId,
				userName,
				userID: new TextEncoder().encode(userId),
				excludeCredentials: exclude.map((id) => ({ id })),
				// a passkey that can be found without typing the email, and asks for the person's PIN or finger
				authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
			});
		},
		async verifyRegistration({ response, challenge, origins, rpId }) {
			const lib = await load();
			const result = await lib.verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origins, expectedRPID: rpId, requireUserVerification: true });
			if (!result.verified || !result.registrationInfo) return null;
			const { credential } = result.registrationInfo;
			return { id: credential.id, publicKey: Buffer.from(credential.publicKey), counter: credential.counter, transports: credential.transports ?? response.response?.transports ?? [] };
		},
		async authenticationOptions({ rpId, allow }) {
			const lib = await load();
			return lib.generateAuthenticationOptions({ rpID: rpId, userVerification: 'required', allowCredentials: allow?.map((id) => ({ id })) });
		},
		async verifyAuthentication({ response, challenge, origins, rpId, passkey }) {
			const lib = await load();
			const result = await lib.verifyAuthenticationResponse({
				response,
				expectedChallenge: challenge,
				expectedOrigin: origins,
				expectedRPID: rpId,
				requireUserVerification: true,
				credential: { id: passkey.id, publicKey: new Uint8Array(passkey.publicKey), counter: passkey.counter, transports: passkey.transports },
			});
			return result.verified ? { counter: result.authenticationInfo.newCounter } : null;
		},
	};
}

type Row = { credential_id: string; user_id: string; visitor_id: string; public_key: Buffer; counter: number; transports: string | null };

/** Who a passkey belongs to: a user of the admin, or a visitor of the site. */
export type Person = { id: string; email: string };

/** Where the passkeys of one kind of account are kept, and what is said about them in the audit log. */
export type Audience = {
	/** Fixed names, put in SQL. */
	table: 'passkeys' | 'visitor_passkeys';
	column: 'user_id' | 'visitor_id';
	/** The prefix of the audit log's actions: `auth` for users, `visitor` for visitors. */
	action: 'auth' | 'visitor';
	collection: 'users' | 'visitors';
};
export const userPasskeys: Audience = { table: 'passkeys', column: 'user_id', action: 'auth', collection: 'users' };
export const visitorPasskeys: Audience = { table: 'visitor_passkeys', column: 'visitor_id', action: 'visitor', collection: 'visitors' };

/**
 * Passkeys of users or of visitors: register one while signed in, then sign in with it instead of the password. A passkey that
 * asks for the person's PIN or finger is two factors in one, so signing in with one skips the code of two-factor login.
 * Challenges are kept in memory for 5 minutes and used once.
 */
export function createPasskeys(
	db: DatabaseSync,
	{
		settings,
		audience = userPasskeys,
		webauthn = libraryWebAuthn(),
		personById,
		sessionUser,
		startSession,
		ticketUser,
		finishTicket,
		confirm,
		addressOf,
	}: {
		/** `auth.passkeys` or `visitors.passkeys`; without it there are none. */
		settings: { rpId: string; rpName?: string; origins: string[] } | undefined;
		audience?: Audience;
		webauthn?: WebAuthn;
		/** The account with an id, or undefined when it is gone or disabled. */
		personById: (id: string) => Person | undefined;
		sessionUser: (token: string) => Person | undefined;
		/** A session for the person, as the login gives. */
		startSession: (c: Context, user: Person, via: string) => Response;
		/** The user a ticket of the password step is for, when it can still be used. */
		ticketUser: (ticket: unknown) => Person | undefined;
		/** Ends the code step of that ticket and starts the session. */
		finishTicket: (c: Context, ticket: string, user: Person, via: string) => Response;
		/** Asks the signed-in person to prove who they are before a passkey is added; null when they have, else the answer. */
		confirm: (c: Context, user: Person, password: unknown) => Promise<Response | null>;
		addressOf?: (c: Context) => string | null;
	},
) {
	const { table, column } = audience;
	const routes = new Hono();
	if (!settings) return { routes, enabled: false };
	const { rpId, rpName = 'brace-cms', origins } = settings;

	const challenges = new Map<string, { purpose: 'register' | 'login' | 'second'; userId: string | null; until: number }>();
	const remember = (challenge: string, purpose: 'register' | 'login' | 'second', userId: string | null) => {
		const now = Date.now();
		for (const [key, old] of challenges) if (old.until <= now) challenges.delete(key);
		challenges.set(hashToken(challenge), { purpose, userId, until: now + 300_000 });
	};
	/** The challenge a browser's answer was made for, used up here, so an answer works once. */
	const claim = (response: any, purpose: 'register' | 'login' | 'second') => {
		let challenge = '';
		try {
			challenge = JSON.parse(Buffer.from(String(response?.response?.clientDataJSON), 'base64url').toString()).challenge;
		} catch {
			return undefined;
		}
		const found = challenges.get(hashToken(String(challenge)));
		challenges.delete(hashToken(String(challenge)));
		return found && found.purpose === purpose && found.until > Date.now() ? { challenge: String(challenge), userId: found.userId } : undefined;
	};

	const byId = db.prepare(`SELECT * FROM ${table} WHERE credential_id = ?`);
	const ofUser = db.prepare(`SELECT credential_id, name, created_at, last_used_at FROM ${table} WHERE ${column} = ? ORDER BY created_at`);
	const idsOfUser = db.prepare(`SELECT credential_id FROM ${table} WHERE ${column} = ?`);
	const insert = db.prepare(`INSERT INTO ${table} (credential_id, ${column}, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
	const used = db.prepare(`UPDATE ${table} SET counter = ?, last_used_at = ? WHERE credential_id = ?`);
	const remove = db.prepare(`DELETE FROM ${table} WHERE credential_id = ? AND ${column} = ?`);
	const perAddress = createLimiter({ max: 30, windowMs: 600_000 });

	const signedIn = (c: Context) => {
		const token = bearer(c.req.header('authorization'));
		return token ? sessionUser(token) : undefined;
	};

	routes.post('/passkeys/options', async (c) => {
		const user = signedIn(c);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		const exclude = (idsOfUser.all(user.id) as { credential_id: string }[]).map((r) => r.credential_id);
		const options = await webauthn.registrationOptions({ rpId, rpName, userId: user.id, userName: user.email, exclude });
		remember(options.challenge, 'register', user.id);
		return c.json(options);
	});

	routes.post('/passkeys', async (c) => {
		const user = signedIn(c);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		const body = await c.req.json().catch(() => null);
		const denied = await confirm(c, user, body?.password);
		if (denied) return denied;
		const claimed = claim(body?.response, 'register');
		if (!claimed || claimed.userId !== user.id) return c.json({ error: 'passkey_failed' }, 400);
		const made = await webauthn.verifyRegistration({ response: body.response, challenge: claimed.challenge, origins, rpId }).catch(() => null);
		if (!made || byId.get(made.id)) return c.json({ error: 'passkey_failed' }, 400);
		const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : 'Passkey';
		insert.run(made.id, user.id, made.publicKey, made.counter, JSON.stringify(made.transports), name, new Date().toISOString());
		note(c, { action: `${audience.action}.passkey_added`, actor: user.email, collection: audience.collection, entryId: user.id });
		return c.json({ id: made.id, name }, 201);
	});

	routes.get('/passkeys', (c) => {
		const user = signedIn(c);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		return c.json(ofUser.all(user.id));
	});

	routes.delete('/passkeys/:id', (c) => {
		const user = signedIn(c);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		if (!remove.run(c.req.param('id'), user.id).changes) return c.json({ error: 'not_found' }, 404);
		note(c, { action: `${audience.action}.passkey_removed`, actor: user.email, collection: audience.collection, entryId: user.id });
		return c.body(null, 204);
	});

	// signing in: no email asked, so the options say nothing about who has an account
	routes.post('/passkey/options', async (c) => {
		const wait = perAddress.hit(addressOf?.(c) ?? '');
		if (wait) {
			c.header('Retry-After', String(wait));
			return c.json({ error: 'too_many_attempts', retryAfter: wait }, 429);
		}
		const options = await webauthn.authenticationOptions({ rpId });
		remember(options.challenge, 'login', null);
		return c.json(options);
	});

	routes.post('/passkey/login', async (c) => {
		const wait = perAddress.hit(addressOf?.(c) ?? '');
		if (wait) {
			c.header('Retry-After', String(wait));
			return c.json({ error: 'too_many_attempts', retryAfter: wait }, 429);
		}
		const body = await c.req.json().catch(() => null);
		const claimed = claim(body?.response, 'login');
		const row = claimed ? (byId.get(String(body.response?.id)) as Row | undefined) : undefined;
		const failed = () => {
			note(c, { action: `${audience.action}.login_failed`, actor: 'passkey', details: { passkey: true }, always: true });
			return c.json({ error: 'passkey_failed' }, 401);
		};
		if (!claimed || !row) return failed();
		const passkey: StoredPasskey = { id: row.credential_id, publicKey: Buffer.from(row.public_key), counter: row.counter, transports: row.transports ? JSON.parse(row.transports) : [] };
		const checked = await webauthn.verifyAuthentication({ response: body.response, challenge: claimed.challenge, origins, rpId, passkey }).catch(() => null);
		// a counter that doesn't go up means the passkey was copied, unless the authenticator has none (it stays 0)
		if (!checked || (row.counter > 0 && checked.counter <= row.counter)) return failed();
		const user = personById(row[column]);
		if (!user) return failed();
		used.run(checked.counter, new Date().toISOString(), row.credential_id);
		return startSession(c, user, 'passkey');
	});

	// the code step of two-factor login, answered with a passkey of the user who gave the password
	const limited = (c: Context) => {
		const wait = perAddress.hit(addressOf?.(c) ?? '');
		if (!wait) return undefined;
		c.header('Retry-After', String(wait));
		return c.json({ error: 'too_many_attempts', retryAfter: wait }, 429);
	};

	routes.post('/passkey/second/options', async (c) => {
		const tooMany = limited(c);
		if (tooMany) return tooMany;
		const body = await c.req.json().catch(() => null);
		const user = ticketUser(body?.ticket);
		if (!user) return c.json({ error: 'login_expired' }, 401);
		const allow = (idsOfUser.all(user.id) as { credential_id: string }[]).map((r) => r.credential_id);
		if (!allow.length) return c.json({ error: 'passkey_failed' }, 401);
		const options = await webauthn.authenticationOptions({ rpId, allow });
		remember(options.challenge, 'second', user.id);
		return c.json(options);
	});

	routes.post('/passkey/second', async (c) => {
		const tooMany = limited(c);
		if (tooMany) return tooMany;
		const body = await c.req.json().catch(() => null);
		const user = ticketUser(body?.ticket);
		if (!user) return c.json({ error: 'login_expired' }, 401);
		const claimed = claim(body?.response, 'second');
		const row = claimed ? (byId.get(String(body.response?.id)) as Row | undefined) : undefined;
		// not counted toward the lock on the email: a signature can't be guessed, so only the limit per address applies
		const failed = () => {
			note(c, { action: `${audience.action}.login_failed`, actor: user.email, details: { step: 'passkey' }, always: true });
			return c.json({ error: 'passkey_failed' }, 401);
		};
		if (!claimed || !row || claimed.userId !== user.id || row[column] !== user.id) return failed();
		const passkey: StoredPasskey = { id: row.credential_id, publicKey: Buffer.from(row.public_key), counter: row.counter, transports: row.transports ? JSON.parse(row.transports) : [] };
		const checked = await webauthn.verifyAuthentication({ response: body.response, challenge: claimed.challenge, origins, rpId, passkey }).catch(() => null);
		if (!checked || (row.counter > 0 && checked.counter <= row.counter)) return failed();
		used.run(checked.counter, new Date().toISOString(), row.credential_id);
		return finishTicket(c, body.ticket, user, 'passkey');
	});

	return { routes, enabled: true };
}
