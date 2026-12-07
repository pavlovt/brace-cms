import { createHash, createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { createLimiter } from './limits.ts';
import { qrSvg } from './qr.ts';
import type { createTokens } from './tokens.ts';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

import type { Outside } from './outside.ts';

export type User = { id: string; email: string; role: string };

/** Stored as `scrypt$<salt>$<hash>`, both base64. */
export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const hash = await scryptAsync(password, salt, 64);
	return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const [scheme, salt, hash] = stored.split('$');
	if (scheme !== 'scrypt' || !salt || !hash) return false;
	const expected = Buffer.from(hash, 'base64');
	const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length);
	return timingSafeEqual(actual, expected);
}

/** Tokens are stored only as a hash, so a copy of the database can't be used to log in. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** HOTP (RFC 4226) for a counter; TOTP (RFC 6238) passes the number of the 30-second step. Six digits. */
export function totp(secret: Buffer, step: number): string {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const mac = createHmac('sha1', secret).update(counter).digest();
	const at = mac[mac.length - 1] & 0xf;
	return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** RFC 4648 base32 without padding, which is how authenticator apps take secrets. */
export function base32(bytes: Buffer): string {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let out = '';
	let bits = 0;
	let value = 0;
	for (const byte of bytes) {
		value = ((value << 8) | byte) & 0xfff;
		bits += 8;
		while (bits >= 5) {
			out += alphabet[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	return bits > 0 ? out + alphabet[(value << (5 - bits)) & 31] : out;
}

/** Turns two-factor login off and forgets the secret and the backup codes. False when no user has the email. */
export function resetTwoFactor(db: DatabaseSync, email: string): boolean {
	const { changes } = db
		.prepare('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_step = NULL, backup_codes = NULL WHERE email = ?')
		.run(email);
	return changes > 0;
}

/** The setting an admin turns on to require every user to log in with two factors. */
export const twoFactorRequiredKey = 'two_factor_required';

const sessionDays = 30;
const ticketMinutes = 5;
const backupCodeCount = 10;

type TwoFactorRow = {
	totp_secret: string | null;
	totp_enabled_at: string | null;
	totp_step: number | null;
	backup_codes: string | null;
};
export const maxFailures = 5;
export const lockMinutes = 15;

export const emailSchema = v.pipe(v.string('Required'), v.trim(), v.toLowerCase(), v.email('Must be an email address'));
const passwordSchema = v.pipe(v.string('Required'), v.minLength(8, 'At least 8 characters'), v.maxLength(200));
const credentials = v.object({ email: emailSchema, password: passwordSchema });

type InviteRow = { id: string; email: string; user_id: string | null; expires_at: string; data: string | null };

/** The role an invite was made for, kept in its JSON `data`. */
const inviteRole = (invite: InviteRow) => (JSON.parse(invite.data ?? '{}') as { role: string }).role;

/**
 * Logging in, the first-run setup and accepting invites. `me` adds what the user may do to
 * `/api/auth/me`.
 */
export function createAuth(
	db: DatabaseSync,
	{
		me,
		outside,
		passwordLogin = true,
		theme,
		links,
		addressOf,
		providers,
		passkeys,
	}: {
		/** Whether users can sign in with a passkey, for the login page. */
		passkeys?: boolean;
		/** The providers people can sign in through, for the login page. */
		providers?: { name: string; label: string }[];
		/** Emailed links: the tokens, the admin's address, and a way to send. Without it there are none. */
		links?: { tokens: ReturnType<typeof createTokens>; url: string; magic: boolean; send: (to: string, subject: string, text: string) => void };
		/** The client's address, for limits. */
		addressOf?: (c: Context) => string | null;
		/** The CSS of the config's admin theme, which the login pages need too. */
		theme?: string;
		me: (user: User) => Record<string, unknown>;
		/** `auth.resolveUser` of the config, when it has one. */
		outside?: (request: Request) => Promise<Outside>;
		passwordLogin?: boolean;
	},
) {
	const countUsers = db.prepare('SELECT count(*) AS n FROM users');
	const userByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
	const insertUser = db.prepare('INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)');
	const setPassword = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
	const deleteSessionsOf = db.prepare('DELETE FROM sessions WHERE user_id = ?');
	const inviteByToken = db.prepare('SELECT * FROM invites WHERE token_hash = ? AND expires_at > ?');
	const deleteInvite = db.prepare('DELETE FROM invites WHERE id = ?');
	const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
	const sessionUser = db.prepare(
		'SELECT users.id, users.email, users.role FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires_at > ?',
	);
	const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
	const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
	const userById = db.prepare('SELECT id, email, role FROM users WHERE id = ?');
	const twoFactorOf = db.prepare('SELECT totp_secret, totp_enabled_at, totp_step, backup_codes FROM users WHERE id = ?');
	const startTwoFactor = db.prepare('UPDATE users SET totp_secret = ?, totp_step = NULL WHERE id = ?');
	const enableTwoFactor = db.prepare('UPDATE users SET totp_enabled_at = ? WHERE id = ?');
	const setStep = db.prepare('UPDATE users SET totp_step = ? WHERE id = ?');
	const setBackupCodes = db.prepare('UPDATE users SET backup_codes = ? WHERE id = ?');
	const requiredSetting = db.prepare('SELECT value FROM settings WHERE key = ?');

	const twoFactor = (userId: string) => twoFactorOf.get(userId) as TwoFactorRow | undefined;
	const enabled = (userId: string) => !!twoFactor(userId)?.totp_enabled_at;
	const required = () => (requiredSetting.get(twoFactorRequiredKey) as { value: string } | undefined)?.value === 'true';

	/** New backup codes, replacing the old ones. Only their hashes are kept, so they are shown once. */
	const newBackupCodes = (userId: string) => {
		const codes = Array.from({ length: backupCodeCount }, () => String(randomInt(0, 1e10)).padStart(10, '0'));
		setBackupCodes.run(JSON.stringify(codes.map(hashToken)), userId);
		return codes.map((code) => `${code.slice(0, 5)}-${code.slice(5)}`);
	};

	/** Checks a code from the app or a backup code, and uses it up, so neither works twice. */
	const useCode = (userId: string, input: unknown): 'app' | 'backup' | null => {
		const row = twoFactor(userId);
		const code = typeof input === 'string' ? input.replace(/[\s-]/g, '') : '';
		if (!row?.totp_secret) return null;
		if (/^\d{6}$/.test(code)) {
			const secret = Buffer.from(row.totp_secret, 'base64');
			const now = Math.floor(Date.now() / 30_000);
			// a step either side allows for a phone whose clock is a little off
			for (const step of [now - 1, now, now + 1]) {
				if (step > (row.totp_step ?? -1) && timingSafeEqual(Buffer.from(totp(secret, step)), Buffer.from(code))) {
					setStep.run(step, userId);
					return 'app';
				}
			}
		} else if (/^\d{10}$/.test(code) && row.backup_codes) {
			const hashes = JSON.parse(row.backup_codes) as string[];
			const at = hashes.indexOf(hashToken(code));
			if (at >= 0) {
				setBackupCodes.run(JSON.stringify(hashes.toSpliced(at, 1)), userId);
				return 'backup';
			}
		}
		return null;
	};

	const setupRequired = () => (countUsers.get() as { n: number }).n === 0;

	const startSession = (userId: string) => {
		const token = randomBytes(32).toString('base64url');
		const now = Date.now();
		deleteExpired.run(new Date(now).toISOString());
		insertSession.run(hashToken(token), userId, new Date(now + sessionDays * 86_400_000).toISOString());
		return token;
	};

	/** The user a session token belongs to, or undefined when it is unknown or expired. */
	const userForToken = (token: string): User | undefined =>
		sessionUser.get(hashToken(token), new Date().toISOString()) as User | undefined;

	// Failed logins per email, in memory. The admin calls the API from its own server, so the
	// client's IP isn't known here; limiting by email still stops guessing one account's password.
	const failures = new Map<string, { count: number; until: number }>();
	const lockedFor = (email: string) => {
		const entry = failures.get(email);
		if (!entry || entry.until <= Date.now()) return 0;
		return entry.count >= maxFailures ? Math.ceil((entry.until - Date.now()) / 1000) : 0;
	};
	const recordFailure = (email: string) => {
		const now = Date.now();
		if (failures.size > 10_000) {
			for (const [key, old] of failures) if (old.until <= now) failures.delete(key);
		}
		const entry = failures.get(email);
		if (!entry || entry.until <= now) failures.set(email, { count: 1, until: now + lockMinutes * 60_000 });
		else entry.count++;
	};

	const tooMany = (c: Context, wait: number) => {
		c.header('Retry-After', String(wait));
		return c.json({ error: 'too_many_attempts', retryAfter: wait }, 429);
	};

	// What the password step hands to the code step, in memory like the failures above.
	const tickets = new Map<string, { userId: string; email: string; until: number }>();
	const newTicket = (user: { id: string; email: string }) => {
		const now = Date.now();
		for (const [key, old] of tickets) if (old.until <= now) tickets.delete(key);
		const ticket = randomBytes(32).toString('base64url');
		tickets.set(hashToken(ticket), { userId: user.id, email: user.email, until: now + ticketMinutes * 60_000 });
		return ticket;
	};

	// a hash to check against when the email is unknown, so both cases take as long
	const dummyHash = hashPassword(randomUUID());

	const routes = new Hono();

	routes.get('/status', (c) =>
		c.json({
			setupRequired: passwordLogin && setupRequired(),
			...(providers?.length ? { providers } : {}),
			...(passkeys ? { passkeys: true } : {}),
			...(links && passwordLogin ? { passwordReset: true, ...(links.magic ? { magicLinks: true } : {}) } : {}),
			...(outside ? { outside: true, passwordLogin } : {}),
			...(theme ? { theme } : {}),
		}),
	);

	if (!passwordLogin) {
		const off = (c: Context) => c.json({ error: 'password_login_off' }, 404);
		for (const path of ['/setup', '/login', '/login/code', '/invite/:token']) routes.post(path, off);
	}

	routes.post('/setup', async (c) => {
		const parsed = v.safeParse(credentials, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const hash = await hashPassword(parsed.output.password);
		// checked after hashing, so two setups sent at once can't both get past it
		if (!setupRequired()) return c.json({ error: 'setup_done' }, 409);
		const user: User = { id: randomUUID(), email: parsed.output.email, role: 'admin' };
		insertUser.run(user.id, user.email, hash, user.role, new Date().toISOString());
		note(c, { action: 'auth.setup', actor: user.email, collection: 'users', entryId: user.id });
		return c.json({ token: startSession(user.id), user }, 201);
	});

	routes.post('/login', async (c) => {
		const body = await c.req.json();
		const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
		const password = typeof body?.password === 'string' ? body.password : '';

		// failures are logged too, which is what a log of logins is for
		note(c, { action: 'auth.login_failed', actor: email, always: true });
		const wait = lockedFor(email);
		if (wait) {
			note(c, { action: 'auth.login_failed', actor: email, details: { locked: true }, always: true });
			return tooMany(c, wait);
		}
		const row = userByEmail.get(email) as (User & { password_hash: string }) | undefined;
		const ok = await verifyPassword(password, row?.password_hash ?? (await dummyHash));
		if (!row || !ok) {
			recordFailure(email);
			return c.json({ error: 'invalid_credentials' }, 401);
		}
		if (enabled(row.id)) {
			// the failures are kept: the right password mustn't buy more guesses at the code
			note(c, { action: 'auth.login_password', actor: row.email, collection: 'users', entryId: row.id });
			return c.json({ twoFactor: true, ticket: newTicket(row) });
		}
		failures.delete(email);
		note(c, { action: 'auth.login', actor: row.email, collection: 'users', entryId: row.id });
		return c.json({ token: startSession(row.id), user: { id: row.id, email: row.email, role: row.role } });
	});

	routes.post('/login/code', async (c) => {
		const body = await c.req.json();
		const key = hashToken(typeof body?.ticket === 'string' ? body.ticket : '');
		const ticket = tickets.get(key);
		const user = ticket && ticket.until > Date.now() ? (userById.get(ticket.userId) as User | undefined) : undefined;
		if (!ticket || !user || !enabled(user.id)) return c.json({ error: 'login_expired' }, 401);
		note(c, { action: 'auth.login_failed', actor: ticket.email, details: { step: 'code' }, always: true });
		const wait = lockedFor(ticket.email);
		if (wait) return tooMany(c, wait);
		const used = useCode(user.id, body?.code);
		if (!used) {
			recordFailure(ticket.email);
			return c.json({ error: 'invalid_code' }, 401);
		}
		tickets.delete(key);
		failures.delete(ticket.email);
		note(c, { action: 'auth.login', actor: user.email, collection: 'users', entryId: user.id, details: { twoFactor: used } });
		return c.json({ token: startSession(user.id), user });
	});

	routes.post('/logout', (c) => {
		const token = bearer(c.req.header('authorization'));
		const user = token ? userForToken(token) : undefined;
		if (user) note(c, { action: 'auth.logout', actor: user.email, collection: 'users', entryId: user.id });
		if (token) deleteSession.run(hashToken(token));
		return c.body(null, 204);
	});

	routes.get('/me', async (c) => {
		const found = await outside?.(c.req.raw);
		if (found) {
			if ('refused' in found) return c.json({ error: found.refused }, found.refused === 'no_role' ? 403 : 500);
			return c.json({ user: found.user, ...me(found.user), twoFactor: { enabled: false, required: false }, outside: true });
		}
		const token = bearer(c.req.header('authorization'));
		const user = token && userForToken(token);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		return c.json({ user, ...me(user), twoFactor: { enabled: enabled(user.id), required: required() } });
	});

	// Setting up two-factor login. These are mounted before the token check of the other routes,
	// so a user who must set it up can still reach them.
	const sessionOf = (c: Context) => {
		const token = bearer(c.req.header('authorization'));
		return token ? userForToken(token) : undefined;
	};

	const otpSetup = (email: string, secret: Buffer) => {
		const key = base32(secret);
		const uri = `otpauth://totp/brace-cms:${encodeURIComponent(email)}?secret=${key}&issuer=brace-cms`;
		return { secret: key, uri, qr: qrSvg(uri) };
	};

	routes.get('/two-factor', (c) => {
		const user = sessionOf(c);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		const row = twoFactor(user.id)!;
		return c.json({
			enabled: !!row.totp_enabled_at,
			enabledAt: row.totp_enabled_at,
			backupCodes: row.backup_codes ? (JSON.parse(row.backup_codes) as string[]).length : 0,
			required: required(),
			setup: row.totp_secret && !row.totp_enabled_at ? otpSetup(user.email, Buffer.from(row.totp_secret, 'base64')) : null,
		});
	});

	routes.post('/two-factor/setup', (c) => {
		const user = sessionOf(c);
		if (!user) return c.json({ error: 'unauthorized' }, 401);
		if (enabled(user.id)) return c.json({ error: 'already_enabled' }, 409);
		const secret = randomBytes(20);
		startTwoFactor.run(secret.toString('base64'), user.id);
		note(c, { action: 'auth.two_factor_setup', actor: user.email, collection: 'users', entryId: user.id });
		return c.json(otpSetup(user.email, secret));
	});

	/** A route that changes two-factor login and takes a code, under the same limit as logging in. */
	const withCode = (path: string, action: string, wanted: 'on' | 'off', run: (c: Context, user: User) => Response) =>
		routes.post(path, async (c) => {
			const user = sessionOf(c);
			if (!user) return c.json({ error: 'unauthorized' }, 401);
			const body = await c.req.json();
			const row = twoFactor(user.id)!;
			if (wanted === 'on' && !row.totp_enabled_at) return c.json({ error: 'not_enabled' }, 409);
			if (wanted === 'off' && row.totp_enabled_at) return c.json({ error: 'already_enabled' }, 409);
			if (!row.totp_secret) return c.json({ error: 'no_setup' }, 409);
			const wait = lockedFor(user.email);
			if (wait) return tooMany(c, wait);
			if (!useCode(user.id, body?.code)) {
				note(c, { action: 'auth.two_factor_failed', actor: user.email, collection: 'users', entryId: user.id, always: true });
				recordFailure(user.email);
				return c.json({ error: 'invalid_code' }, 400);
			}
			note(c, { action, actor: user.email, collection: 'users', entryId: user.id });
			return run(c, user);
		});

	withCode('/two-factor/enable', 'auth.two_factor_enable', 'off', (c, user) => {
		enableTwoFactor.run(new Date().toISOString(), user.id);
		return c.json({ backupCodes: newBackupCodes(user.id) });
	});
	withCode('/two-factor/backup-codes', 'auth.backup_codes', 'on', (c, user) => c.json({ backupCodes: newBackupCodes(user.id) }));
	withCode('/two-factor/disable', 'auth.two_factor_disable', 'on', (c, user) => {
		resetTwoFactor(db, user.email);
		return c.body(null, 204);
	});

	const findInvite = (token: string) => inviteByToken.get(hashToken(token), new Date().toISOString()) as InviteRow | undefined;

	routes.get('/invite/:token', (c) => {
		const invite = findInvite(c.req.param('token'));
		if (!invite) return c.json({ error: 'not_found' }, 404);
		return c.json({ email: invite.email, role: inviteRole(invite), reset: invite.user_id !== null });
	});

	// An invite makes a new user; a reset link sets a new password and ends the user's sessions.
	routes.post('/invite/:token', async (c) => {
		const body = await c.req.json();
		const parsed = v.safeParse(v.object({ password: passwordSchema }), body);
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const hash = await hashPassword(parsed.output.password);
		// looked up after hashing, so the same link can't be used twice at once
		const invite = findInvite(c.req.param('token'));
		if (!invite) return c.json({ error: 'not_found' }, 404);
		let user: User;
		if (invite.user_id) {
			user = userById.get(invite.user_id) as User;
			setPassword.run(hash, user.id);
			deleteSessionsOf.run(user.id);
		} else {
			if (userByEmail.get(invite.email)) return c.json({ error: 'email_taken' }, 409);
			user = { id: randomUUID(), email: invite.email, role: inviteRole(invite) };
			insertUser.run(user.id, user.email, hash, user.role, new Date().toISOString());
		}
		deleteInvite.run(invite.id);
		note(c, {
			action: invite.user_id ? 'user.password_reset' : 'user.join',
			actor: user.email,
			collection: 'users',
			entryId: user.id,
			details: invite.user_id ? null : { role: user.role },
		});
		// a reset link sets the password only: the code is still asked for
		if (invite.user_id && enabled(user.id)) return c.json({ twoFactor: true, ticket: newTicket(user) });
		return c.json({ token: startSession(user.id), user }, invite.user_id ? 200 : 201);
	});

	// Links by email. The answer to asking for one is the same whether the email has an account or not, and the
	// limits are the same too, so neither tells anyone which emails are users.
	if (links && passwordLogin) {
		const perEmail = createLimiter({ max: 5, windowMs: 3_600_000 });
		const perAddress = createLimiter({ max: 20, windowMs: 3_600_000 });
		const sendLink = (kind: 'reset' | 'magic', path: string, subject: string, intro: string) =>
			routes.post(`/${path}`, async (c) => {
				if (kind === 'magic' && !links.magic) return c.json({ error: 'not_found' }, 404);
				const body = await c.req.json().catch(() => null);
				const parsed = v.safeParse(v.object({ email: emailSchema }), body);
				if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
				const { email } = parsed.output;
				const wait = Math.max(perEmail.hit(`${kind}:${email}`), perAddress.hit(`${kind}:${addressOf?.(c) ?? ''}`));
				if (wait) return tooMany(c, wait);
				const user = userByEmail.get(email) as (User & { password_hash: string }) | undefined;
				if (user) {
					const token = links.tokens.issue(kind, 'user', user.id, user.email);
					links.send(user.email, subject, `${intro}\n\n${links.url}/${kind === 'reset' ? 'reset' : 'login/link'}?token=${token}\n`);
				}
				note(c, { action: 'auth.link_requested', actor: email, details: { kind }, always: true });
				return c.json({ ok: true }, 202);
			});
		sendLink('reset', 'password-reset', 'Reset your password', 'Somebody asked to reset the password of this account. The link works once, for 30 minutes. If it was not you, ignore this email.');
		sendLink('magic', 'magic-link', 'Your sign-in link', 'Open this link to sign in. It works once, for 15 minutes. If it was not you, ignore this email.');

		routes.post('/password-reset/confirm', async (c) => {
			const body = await c.req.json().catch(() => null);
			const parsed = v.safeParse(v.object({ password: passwordSchema }), body);
			if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
			const hash = await hashPassword(parsed.output.password);
			// used up after hashing, by one statement, so the same link can't be used twice at once
			const used = links.tokens.consume((body as { token?: unknown }).token, 'reset');
			const user = used?.subject === 'user' ? (userById.get(used.subject_id) as User | undefined) : undefined;
			if (!user) return c.json({ error: 'not_found' }, 404);
			setPassword.run(hash, user.id);
			deleteSessionsOf.run(user.id);
			// a passkey added by whoever held a session must not outlive the reset
			db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(user.id);
			links.tokens.revoke('user', user.id);
			note(c, { action: 'auth.password_reset', actor: user.email, collection: 'users', entryId: user.id });
			// the password only: signing in still takes the login, with the code when it is on
			return c.json({ ok: true });
		});

		routes.post('/magic-link/confirm', async (c) => {
			if (!links.magic) return c.json({ error: 'not_found' }, 404);
			const body = await c.req.json().catch(() => null);
			const used = links.tokens.consume(body?.token, 'magic');
			const user = used?.subject === 'user' ? (userById.get(used.subject_id) as User | undefined) : undefined;
			if (!user) return c.json({ error: 'not_found' }, 404);
			// a link replaces the password, not the second step
			if (enabled(user.id)) {
				note(c, { action: 'auth.login_password', actor: user.email, collection: 'users', entryId: user.id, details: { magicLink: true } });
				return c.json({ twoFactor: true, ticket: newTicket(user) });
			}
			note(c, { action: 'auth.login', actor: user.email, collection: 'users', entryId: user.id, details: { magicLink: true } });
			return c.json({ token: startSession(user.id), user });
		});
	}

	/** An admin requires two-factor login and this user hasn't turned it on. */
	const mustSetUpTwoFactor = (userId: string) => required() && !enabled(userId);

	/** Finishes a sign-in that someone else vouched for, as a provider does: the code step when it is on, else a session. A passkey that checked the person already is two factors, so it skips the code. */
	const signIn = (c: Context, user: User, via: string, skipCode = false) => {
		if (enabled(user.id) && !skipCode) {
			note(c, { action: 'auth.login_password', actor: user.email, collection: 'users', entryId: user.id, details: { via } });
			return c.json({ twoFactor: true, ticket: newTicket(user) });
		}
		note(c, { action: 'auth.login', actor: user.email, collection: 'users', entryId: user.id, details: { via } });
		return c.json({ token: startSession(user.id), user });
	};

	/** The user a ticket of the code step is for; undefined when it is unknown or expired, or two-factor login is off. */
	const ticketUser = (ticket: unknown) => {
		const found = tickets.get(hashToken(typeof ticket === 'string' ? ticket : ''));
		const user = found && found.until > Date.now() ? (userById.get(found.userId) as User | undefined) : undefined;
		return user && enabled(user.id) ? user : undefined;
	};

	/** Ends the code step with something done elsewhere, such as a passkey, which asks for the person's PIN or finger. */
	const finishTicket = (c: Context, ticket: string, user: User, via: string) => {
		tickets.delete(hashToken(ticket));
		failures.delete(user.email);
		note(c, { action: 'auth.login', actor: user.email, collection: 'users', entryId: user.id, details: { twoFactor: via } });
		return c.json({ token: startSession(user.id), user });
	};

	/**
	 * Asks a signed-in user to prove who they are again before something that lets someone sign in later, such as adding a
	 * passkey: their password, under the login's limit, or, for an account with none, a session started in the last 10
	 * minutes. Null when it is proved, else the answer to send.
	 */
	const confirm = async (c: Context, user: User, password: unknown): Promise<Response | null> => {
		const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as { password_hash: string } | undefined;
		if (!row) return c.json({ error: 'unauthorized' }, 401);
		if (row.password_hash) {
			const wait = lockedFor(user.email);
			if (wait) return tooMany(c, wait);
			if (!(await verifyPassword(typeof password === 'string' ? password : '', row.password_hash))) {
				recordFailure(user.email);
				note(c, { action: 'auth.login_failed', actor: user.email, details: { step: 'confirm' }, always: true });
				return c.json({ error: 'invalid_credentials' }, 401);
			}
			return null;
		}
		const started = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hashToken(bearer(c.req.header('authorization')) ?? '')) as { expires_at: string } | undefined;
		const age = started ? Date.now() - (Date.parse(started.expires_at) - sessionDays * 86_400_000) : Infinity;
		return age > 10 * 60_000 ? c.json({ error: 'sign_in_again' }, 403) : null;
	};

	return { routes, userForToken, mustSetUpTwoFactor, signIn, ticketUser, finishTicket, confirm };
}

export function bearer(header: string | undefined): string | undefined {
	const match = header?.match(/^Bearer\s+(\S+)$/i);
	return match?.[1];
}
