// Accounts for the people who visit a site (members areas, gated content), kept apart from the admin's users: their
// own tables, their own session tokens (`bv_…`), no roles, and no way to write entries. Access rules can name them.
import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Delete, Get, Patch, Post } from 'hinojs';
import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { seededBug, validate, type Collection, type Config, type Field } from '@brace-cms/schema';
import type { Context } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { bearer, emailSchema, hashPassword, hashToken, verifyPassword } from './auth.ts';
import { createTwoFactor, type Realm } from 'brace-auth';
import { transaction } from './db.ts';
import { createLimiter } from './limits.ts';
import type { ShopData } from './shop-privacy.ts';
import type { createTokens } from './tokens.ts';

/** Where visitors' rows live; they share the library's two-factor and passkey code with the admin's users. */
export const visitorRealm: Realm = {
	accounts: 'visitors',
	sessions: 'visitor_sessions',
	passkeys: 'visitor_passkeys',
	idColumn: 'visitor_id',
	subject: 'visitor',
	event: { prefix: 'visitor', realm: 'visitors' },
};

export const visitorPrefix = 'bv_';
const sessionDays = 30;

/** A visitor as access rules see them. */
export type Visitor = { id: string; email: string; verified: boolean; profile: Record<string, unknown> };

type Row = {
	id: string;
	email: string;
	password_hash: string;
	profile: string;
	email_verified_at: string | null;
	created_at: string;
	disabled_at: string | null;
};

const toVisitor = (row: Row): Visitor => ({
	id: row.id,
	email: row.email,
	verified: row.email_verified_at !== null,
	profile: JSON.parse(row.profile),
});
const passwordSchema = v.pipe(v.string('Required'), v.minLength(8, 'At least 8 characters'), v.maxLength(200));

export function createVisitors(
	db: DatabaseSync,
	{
		config,
		tokens,
		send,
		addressOf,
		isAdmin,
	}: {
		config: Config;
		tokens: ReturnType<typeof createTokens>;
		send: (to: string, subject: string, text: string) => void;
		addressOf?: (c: Context) => string | null;
		/** Whether the caller is an admin, who may list, disable and delete visitors. */
		isAdmin: (c: Context) => boolean;
	},
) {
	const settings = config.visitors;
	const fields: Field[] = settings?.fields ?? [];
	const asCollection = { slug: 'visitors', fields } as Collection;
	const links = settings?.links;
	const link = (template: string, token: string) => template.replace('{token}', encodeURIComponent(token));

	const byEmail = db.prepare('SELECT * FROM visitors WHERE email = ?');
	const byId = db.prepare('SELECT * FROM visitors WHERE id = ?');
	const insert = db.prepare(
		'INSERT INTO visitors (id, email, password_hash, profile, created_at) VALUES (?, ?, ?, ?, ?)',
	);
	const verify = db.prepare('UPDATE visitors SET email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?');
	// An account nobody has proved the email of may have been made by someone else, who chose its password. The
	// person who proves they own the email another way (a provider, a sign-in link) gets it without that password.
	const claim = (row: Row) => {
		if (row.email_verified_at) return;
		transaction(db, () => {
			db.prepare("UPDATE visitors SET password_hash = '' WHERE id = ?").run(row.id);
			db.prepare('DELETE FROM visitor_sessions WHERE visitor_id = ?').run(row.id);
			db.prepare('DELETE FROM visitor_passkeys WHERE visitor_id = ?').run(row.id);
		});
	};
	const setPassword = db.prepare('UPDATE visitors SET password_hash = ? WHERE id = ?');
	const setProfile = db.prepare('UPDATE visitors SET profile = ? WHERE id = ?');
	const insertSession = db.prepare(
		'INSERT INTO visitor_sessions (token_hash, visitor_id, expires_at) VALUES (?, ?, ?)',
	);
	const sessionVisitor = db.prepare(
		'SELECT visitors.* FROM visitor_sessions JOIN visitors ON visitors.id = visitor_sessions.visitor_id WHERE token_hash = ? AND expires_at > ? AND disabled_at IS NULL',
	);
	const deleteSession = db.prepare('DELETE FROM visitor_sessions WHERE token_hash = ?');
	const deleteSessionsOf = db.prepare('DELETE FROM visitor_sessions WHERE visitor_id = ?');
	const deleteOtherSessions = db.prepare('DELETE FROM visitor_sessions WHERE visitor_id = ? AND token_hash != ?');
	const deleteExpired = db.prepare('DELETE FROM visitor_sessions WHERE expires_at <= ?');

	const startSession = (id: string) => {
		const token = visitorPrefix + randomBytes(32).toString('base64url');
		const now = Date.now();
		deleteExpired.run(new Date(now).toISOString());
		insertSession.run(hashToken(token), id, new Date(now + sessionDays * 86_400_000).toISOString());
		return token;
	};

	/** The visitor a session token belongs to; undefined when unknown, expired, or the visitor is disabled. */
	const forToken = (token: string): Visitor | undefined => {
		const row = sessionVisitor.get(hashToken(token), new Date().toISOString()) as Row | undefined;
		return row ? toVisitor(row) : undefined;
	};

	/** The submissions that are a visitor's: sent while signed in, or with their email in a field. */
	const submissionsOf = (id: string, email: string) => {
		const rows = db
			.prepare('SELECT id, form, data, created_at FROM submissions WHERE visitor_id = ? OR instr(lower(data), ?) > 0')
			.all(id, email.toLowerCase()) as { id: string; form: string; data: string; created_at: string }[];
		return rows.filter((r) => {
			const data = JSON.parse(r.data) as Record<string, unknown>;
			return (
				Object.values(data).some((value) => typeof value === 'string' && value.toLowerCase() === email.toLowerCase()) ||
				db.prepare('SELECT 1 FROM submissions WHERE id = ? AND visitor_id = ?').get(r.id, id)
			);
		});
	};

	/** Everything kept about a visitor, to give to them: no password hash, no tokens. */
	const exportOf = (id: string) => {
		const row = byId.get(id) as Row | undefined;
		if (!row) return null;
		const count = (sql: string) => (db.prepare(sql).get(id) as { n: number }).n;
		return {
			account: {
				id: row.id,
				email: row.email,
				verified: row.email_verified_at !== null,
				createdAt: row.created_at,
				disabled: row.disabled_at !== null,
			},
			profile: JSON.parse(row.profile),
			identities: db
				.prepare(
					"SELECT provider, email, created_at AS createdAt FROM identities WHERE owner = 'visitor' AND owner_id = ?",
				)
				.all(id),
			submissions: submissionsOf(id, row.email).map((s) => ({
				id: s.id,
				form: s.form,
				createdAt: s.created_at,
				data: JSON.parse(s.data),
			})),
			sessions: count('SELECT count(*) AS n FROM visitor_sessions WHERE visitor_id = ?'),
			passkeys: db
				.prepare(
					'SELECT name, created_at AS createdAt, last_used_at AS lastUsedAt FROM visitor_passkeys WHERE visitor_id = ? ORDER BY created_at',
				)
				.all(id),
		};
	};

	/** The shop's part of an export and of a deletion, once the shop is set up (`attachShop`); none without a shop. */
	let shopData: ShopData | undefined;
	const attachShop = (data: ShopData) => {
		shopData = data;
	};
	/** The export with the visitor's orders and checkouts in it, when there is a shop. */
	const withShop = async (c: Context, data: NonNullable<ReturnType<typeof exportOf>>) =>
		shopData ? { ...data, ...(await shopData.export(c, data.account.id)) } : data;

	/** Removes a visitor and everything kept about them, their submissions included. */
	const forget = (id: string) => {
		transaction(db, () => {
			const row = byId.get(id) as Row | undefined;
			if (row)
				for (const s of submissionsOf(id, row.email)) db.prepare('DELETE FROM submissions WHERE id = ?').run(s.id);
			db.prepare('DELETE FROM visitor_sessions WHERE visitor_id = ?').run(id);
			db.prepare("DELETE FROM auth_tokens WHERE subject = 'visitor' AND subject_id = ?").run(id);
			db.prepare("DELETE FROM identities WHERE owner = 'visitor' AND owner_id = ?").run(id);
			db.prepare('DELETE FROM visitor_passkeys WHERE visitor_id = ?').run(id);
			db.prepare('DELETE FROM visitors WHERE id = ?').run(id);
		});
	};

	/**
	 * The visitor a provider's sign-in is: the one with that provider's id, else the one with the email when the
	 * provider vouches for it, else a new one when sign-up is open. Null when none. Such a visitor has no password
	 * until they reset it, and their profile is empty.
	 */
	const signInWith = (
		provider: string,
		who: { subject: string; email: string | null },
		vouched: boolean,
	): string | null => {
		const known = db
			.prepare("SELECT owner_id FROM identities WHERE provider = ? AND subject = ? AND owner = 'visitor'")
			.get(provider, who.subject) as { owner_id: string } | undefined;
		let row = known ? (byId.get(known.owner_id) as Row | undefined) : undefined;
		if (!row && who.email && vouched) row = byEmail.get(who.email) as Row | undefined;
		if (!row) {
			if (settings?.signup === false || !who.email || !vouched) return null;
			const id = randomUUID();
			insert.run(id, who.email, '', '{}', new Date().toISOString());
			row = byId.get(id) as Row;
		}
		if (row.disabled_at) return null;
		// the provider vouched for the email, so it is confirmed
		if (vouched) {
			claim(row);
			verify.run(new Date().toISOString(), row.id);
		}
		db.prepare(
			"INSERT OR REPLACE INTO identities (provider, subject, owner, owner_id, email, created_at) VALUES (?, ?, 'visitor', ?, ?, ?)",
		).run(provider, who.subject, row.id, who.email, new Date().toISOString());
		return row.id;
	};
	const twoFactor = createTwoFactor(db, visitorRealm);
	// What the password step hands to the code step, in memory: used once, for 5 minutes.
	const tickets = new Map<string, { id: string; until: number }>();
	const newTicket = (id: string) => {
		const now = Date.now();
		for (const [key, old] of tickets) {
			if (old.until <= now) tickets.delete(key);
			else break;
		}
		if (tickets.size >= 10_000) {
			const oldest = tickets.keys().next().value;
			if (oldest !== undefined) tickets.delete(oldest);
		}
		const ticket = randomBytes(32).toString('base64url');
		tickets.set(hashToken(ticket), { id, until: now + 5 * 60_000 });
		return ticket;
	};
	/** Drops the pending code steps of a visitor, as when something that lets someone sign in changes. */
	const revokeTickets = (id: string) => {
		for (const [key, old] of tickets) if (old.id === id) tickets.delete(key);
	};
	/** What a sign-in gives: a session, or a ticket for the code step when the visitor has two-factor login on. */
	const signedIn = async (row: Row, verified = row.email_verified_at !== null) =>
		(await twoFactor.enabled(row.id))
			? { twoFactor: true, ticket: newTicket(row.id) }
			: { token: startSession(row.id), visitor: { ...toVisitor(row), verified } };
	/** The visitor with an id, unless they are gone or disabled. */
	const personById = (id: string) => {
		const row = byId.get(id) as Row | undefined;
		return row && !row.disabled_at ? { id: row.id, email: row.email } : undefined;
	};
	/** A session with no code step, for a sign-in that already was both factors, such as a passkey. */
	const directSession = (id: string) => {
		const row = byId.get(id) as Row;
		return { token: startSession(row.id), visitor: toVisitor(row) };
	};
	/** Signs a visitor in with no code step, as a passkey does, and records it. */
	const signInDirect = (c: Context, person: { id: string; email: string }, via: string) => {
		failures.clear(`email:${person.email}`);
		note(c, {
			action: 'visitor.login',
			actor: person.email,
			collection: 'visitors',
			entryId: person.id,
			details: { via },
		});
		return c.json(directSession(person.id));
	};
	/** The visitor a ticket of the code step is for, when it can still be used and two-factor login is on. */
	const ticketVisitor = async (ticket: unknown) => {
		const found = tickets.get(hashToken(typeof ticket === 'string' ? ticket : ''));
		const row = found && found.until > Date.now() ? (byId.get(found.id) as Row | undefined) : undefined;
		return row && !row.disabled_at && (await twoFactor.enabled(row.id)) ? { id: row.id, email: row.email } : undefined;
	};
	/** Ends the code step with a passkey. */
	const finishTicket = (c: Context, ticket: string, person: { id: string; email: string }, via: string) => {
		tickets.delete(hashToken(ticket));
		failures.clear(`email:${person.email}`);
		note(c, {
			action: 'visitor.login',
			actor: person.email,
			collection: 'visitors',
			entryId: person.id,
			details: { twoFactor: via },
		});
		return c.json(directSession(person.id));
	};
	/** A new session for a visitor, as a login gives. */
	const sessionFor = async (id: string) => {
		const row = byId.get(id) as Row | undefined;
		return row && !row.disabled_at ? signedIn(row) : null;
	};

	const dummyHash = hashPassword(randomUUID());
	// failed passwords, per email and per address: only failures count, so signing in is never what runs a visitor out
	const failures = createLimiter({ max: 5, windowMs: 15 * 60_000 });
	const failuresFrom = createLimiter({ max: 30, windowMs: 15 * 60_000 });
	const perAddress = createLimiter({ max: 20, windowMs: 3_600_000 });
	const perEmail = createLimiter({ max: 5, windowMs: 3_600_000 });
	const tooMany = (c: Context, wait: number) => {
		c.header('Retry-After', String(wait));
		return c.json({ error: 'too_many_attempts', retryAfter: wait }, 429);
	};
	const asked = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, any>;
	const invalid = (c: Context, issues: unknown) => c.json({ error: 'invalid', issues }, 400);
	const visitorOf = (c: Context) => {
		const token = bearer(c.req.header('authorization'));
		return token?.startsWith(visitorPrefix) ? forToken(token) : undefined;
	};
	const tokenOf = (c: Context) => bearer(c.req.header('authorization')) ?? '';
	/**
	 * Asks a signed-in visitor to prove who they are again before something that can't be undone or that lets someone
	 * sign in later: their password, under the login's limit, or, for someone who has none, a session started in the last
	 * 10 minutes. Null when it is proved, else the answer to send.
	 */
	const confirm = async (
		c: Context,
		visitor: { id: string; email: string },
		password: unknown,
	): Promise<Response | null> => {
		const row = byId.get(visitor.id) as Row | undefined;
		if (!row) return c.json({ error: 'unauthorized' }, 401);
		if (row.password_hash) {
			const wait = failures.blocked(`email:${visitor.email}`);
			if (wait) return tooMany(c, wait);
			if (!(await verifyPassword(String(password ?? ''), row.password_hash))) {
				failures.hit(`email:${visitor.email}`);
				return c.json({ error: 'invalid_credentials' }, 401);
			}
			return null;
		}
		const started = db
			.prepare('SELECT expires_at FROM visitor_sessions WHERE token_hash = ?')
			.get(hashToken(tokenOf(c))) as { expires_at: string } | undefined;
		const age = started ? Date.now() - (Date.parse(started.expires_at) - sessionDays * 86_400_000) : Infinity;
		return age > 10 * 60_000 ? c.json({ error: 'sign_in_again' }, 403) : null;
	};

	if (!settings)
		return {
			forToken,
			enabled: false,
			attachShop,
			forget,
			signInWith,
			sessionFor,
			personById,
			directSession,
			signInDirect,
			ticketVisitor,
			finishTicket,
			confirm,
			revokeTickets,
		};

	/** Checks the profile fields; the issues are keyed by field. */
	const checkProfile = (input: unknown, partial: boolean) => {
		if (!fields.length) return { ok: true as const, data: {} as Record<string, unknown> };
		const result = validate(asCollection, input ?? {}, { partial });
		return result.ok
			? { ok: true as const, data: result.data as Record<string, unknown> }
			: { ok: false as const, issues: result.issues };
	};

	const postSignup = handles('/signup', async (c) => {
		if (settings.signup === false) return c.json({ error: 'signup_closed' }, 403);
		const body = await asked(c);
		const parsed = v.safeParse(v.object({ email: emailSchema, password: passwordSchema }), body);
		if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
		const profile = checkProfile(body.profile, false);
		if (!profile.ok) return invalid(c, profile.issues);
		const wait = Math.max(
			perAddress.hit(`signup:${addressOf?.(c) ?? ''}`),
			perEmail.hit(`signup:${parsed.output.email}`),
		);
		if (wait) return tooMany(c, wait);
		// hashed whether or not the address is new, so both take as long
		const hash = await hashPassword(parsed.output.password);
		const { email } = parsed.output;
		const existing = byEmail.get(email) as Row | undefined;
		if (existing) {
			send(
				email,
				'You already have an account',
				'Someone tried to sign up with this address, which already has an account. If it was you, sign in or reset your password. If not, ignore this email.\n',
			);
		} else {
			const id = randomUUID();
			insert.run(id, email, hash, JSON.stringify(profile.data), new Date().toISOString());
			send(
				email,
				'Confirm your email',
				`Confirm your email address to finish signing up:\n\n${link(links!.verify, await tokens.issue('verify', 'visitor', id, email))}\n`,
			);
			note(c, { action: 'visitor.signup', actor: email, collection: 'visitors', entryId: id });
		}
		return c.json({ ok: true }, 202);
	});

	const postVerifyConfirm = handles('/verify/confirm', async (c) => {
		const body = await asked(c);
		const found = await tokens.find(body.token, 'verify');
		const row = found?.subject === 'visitor' ? (byId.get(found.subject_id) as Row | undefined) : undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		// Anyone can sign up with someone else's address and a password of their own. The link alone would hand them a
		// confirmed account, so it takes the password of the sign-up too, which the owner of the address doesn't know.
		if (!row.email_verified_at) {
			if (typeof body.password !== 'string' || !body.password) return invalid(c, { password: ['Required'] });
			const wait = failures.blocked(`email:${row.email}`);
			if (wait) return tooMany(c, wait);
			if (!(await verifyPassword(body.password, row.password_hash))) {
				failures.hit(`email:${row.email}`);
				return c.json({ error: 'invalid_credentials' }, 401);
			}
			failures.clear(`email:${row.email}`);
		}
		// used up only now, so a mistyped password doesn't cost the link
		if (!(await tokens.consume(body.token, 'verify'))) return c.json({ error: 'not_found' }, 404);
		verify.run(new Date().toISOString(), row.id);
		return c.json({ ok: true });
	});

	const postLogin = handles('/login', async (c) => {
		const body = await asked(c);
		const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
		const password = typeof body.password === 'string' ? body.password : '';
		const from = `login:${addressOf?.(c) ?? ''}`;
		const wait = Math.max(failures.blocked(`email:${email}`), failuresFrom.blocked(from));
		if (wait) return tooMany(c, wait);
		const row = byEmail.get(email) as Row | undefined;
		const ok = await verifyPassword(password, row?.password_hash || (await dummyHash));
		if (!row || !ok || row.disabled_at) {
			failures.hit(`email:${email}`);
			failuresFrom.hit(from);
			return c.json({ error: 'invalid_credentials' }, 401);
		}
		// said only to someone who knows the password
		if (!row.email_verified_at) {
			failures.clear(`email:${email}`);
			return c.json({ error: 'not_verified' }, 403);
		}
		if (await twoFactor.enabled(row.id)) {
			// the failures are kept: the right password mustn't buy more guesses at the code
			note(c, { action: 'visitor.login_password', actor: row.email, collection: 'visitors', entryId: row.id });
			return c.json(await signedIn(row));
		}
		failures.clear(`email:${email}`);
		note(c, { action: 'visitor.login', actor: row.email, collection: 'visitors', entryId: row.id });
		return c.json(await signedIn(row));
	});

	const postLoginCode = handles('/login/code', async (c) => {
		const body = await asked(c);
		const key = hashToken(typeof body.ticket === 'string' ? body.ticket : '');
		const ticket = tickets.get(key);
		const row = ticket && ticket.until > Date.now() ? (byId.get(ticket.id) as Row | undefined) : undefined;
		if (!row || row.disabled_at || !(await twoFactor.enabled(row.id))) return c.json({ error: 'login_expired' }, 401);
		const wait = failures.blocked(`email:${row.email}`);
		if (wait) return tooMany(c, wait);
		const used = await twoFactor.useCode(row.id, body.code);
		if (!used) {
			failures.hit(`email:${row.email}`);
			note(c, {
				action: 'visitor.login_failed',
				actor: row.email,
				collection: 'visitors',
				entryId: row.id,
				details: { step: 'code' },
				always: true,
			});
			return c.json({ error: 'invalid_code' }, 401);
		}
		tickets.delete(key);
		failures.clear(`email:${row.email}`);
		note(c, {
			action: 'visitor.login',
			actor: row.email,
			collection: 'visitors',
			entryId: row.id,
			details: { twoFactor: used },
		});
		return c.json({ token: startSession(row.id), visitor: toVisitor(row) });
	});

	const postLogout = handles('/logout', (c) => {
		const token = tokenOf(c);
		if (token.startsWith(visitorPrefix)) deleteSession.run(hashToken(token));
		return c.body(null, 204);
	});

	const getMe = handles('/me', (c) => {
		const visitor = visitorOf(c);
		return visitor ? c.json(visitor) : c.json({ error: 'unauthorized' }, 401);
	});

	const patchMe = handles('/me', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		const body = await asked(c);
		const profile = checkProfile(body.profile, true);
		if (!profile.ok) return invalid(c, profile.issues);
		const merged = { ...visitor.profile, ...profile.data };
		setProfile.run(JSON.stringify(merged), visitor.id);
		return c.json({ ...visitor, profile: merged });
	});

	const postPassword = handles('/password', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		const body = await asked(c);
		const parsed = v.safeParse(v.object({ current: v.string(), password: passwordSchema }), body);
		if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
		const wait = failures.blocked(`email:${visitor.email}`);
		if (wait) return tooMany(c, wait);
		const row = byId.get(visitor.id) as Row;
		if (!(await verifyPassword(parsed.output.current, row.password_hash))) {
			failures.hit(`email:${visitor.email}`);
			return c.json({ error: 'invalid_credentials' }, 401);
		}
		setPassword.run(await hashPassword(parsed.output.password), visitor.id);
		// every other device is signed out
		deleteOtherSessions.run(visitor.id, hashToken(tokenOf(c)));
		revokeTickets(visitor.id);
		note(c, { action: 'visitor.password_changed', actor: visitor.email, collection: 'visitors', entryId: visitor.id });
		return c.json({ ok: true });
	});

	// links by email, answered the same for any address
	const linkRequest = (
		path: string,
		kind: 'reset' | 'magic',
		template: string | undefined,
		subject: string,
		intro: string,
	) =>
		handles(path, async (c) => {
			if (!template) return c.json({ error: 'not_found' }, 404);
			const parsed = v.safeParse(v.object({ email: emailSchema }), await asked(c));
			if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
			const { email } = parsed.output;
			const wait = Math.max(perEmail.hit(`${kind}:${email}`), perAddress.hit(`${kind}:${addressOf?.(c) ?? ''}`));
			if (wait) return tooMany(c, wait);
			const row = byEmail.get(email) as Row | undefined;
			if (row && !row.disabled_at)
				send(email, subject, `${intro}\n\n${link(template, await tokens.issue(kind, 'visitor', row.id, email))}\n`);
			return c.json({ ok: true }, 202);
		});
	const postPasswordReset = linkRequest(
		'/password-reset',
		'reset',
		links?.reset,
		'Reset your password',
		'Open this link to choose a new password. It works once, for 30 minutes. If it was not you, ignore this email.',
	);
	const postMagicLink = linkRequest(
		'/magic-link',
		'magic',
		links?.magic,
		'Your sign-in link',
		'Open this link to sign in. It works once, for 15 minutes. If it was not you, ignore this email.',
	);

	const postPasswordResetConfirm = handles('/password-reset/confirm', async (c) => {
		const body = await asked(c);
		const parsed = v.safeParse(v.object({ password: passwordSchema }), body);
		if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
		const hash = await hashPassword(parsed.output.password);
		const used = await tokens.consume(body.token, 'reset');
		const row = used?.subject === 'visitor' ? (byId.get(used.subject_id) as Row | undefined) : undefined;
		if (!row || row.disabled_at) return c.json({ error: 'not_found' }, 404);
		setPassword.run(hash, row.id);
		// reaching the email proves it
		verify.run(new Date().toISOString(), row.id);
		deleteSessionsOf.run(row.id);
		// a passkey added by whoever held a session must not outlive the reset
		db.prepare('DELETE FROM visitor_passkeys WHERE visitor_id = ?').run(row.id);
		await tokens.revoke('visitor', row.id);
		note(c, { action: 'visitor.password_reset', actor: row.email, collection: 'visitors', entryId: row.id });
		return c.json({ ok: true });
	});

	const postMagicLinkConfirm = handles('/magic-link/confirm', async (c) => {
		const used = links?.magic ? await tokens.consume((await asked(c)).token, 'magic') : undefined;
		const row = used?.subject === 'visitor' ? (byId.get(used.subject_id) as Row | undefined) : undefined;
		if (!row || row.disabled_at) return c.json({ error: 'not_found' }, 404);
		claim(row);
		verify.run(new Date().toISOString(), row.id);
		note(c, {
			action: 'visitor.login',
			actor: row.email,
			collection: 'visitors',
			entryId: row.id,
			details: { magicLink: true },
		});
		return c.json(await signedIn(row, true));
	});

	// A visitor's own two-factor login, as the admin's users have: the same codes and limits.
	const issuer = (() => {
		try {
			return new URL(String(links?.verify).replace('{token}', 'x')).hostname;
		} catch {
			return 'brace-cms';
		}
	})();
	const getTwoFactor = handles('/two-factor', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		const row = (await twoFactor.state(visitor.id))!;
		return c.json({
			enabled: !!row.totp_enabled_at,
			enabledAt: row.totp_enabled_at,
			backupCodes: row.backup_codes ? (JSON.parse(row.backup_codes) as string[]).length : 0,
			setup:
				row.totp_secret && !row.totp_enabled_at
					? twoFactor.otpSetup(visitor.email, Buffer.from(row.totp_secret, 'base64'), issuer)
					: null,
		});
	});
	const postTwoFactorSetup = handles('/two-factor/setup', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		if (await twoFactor.enabled(visitor.id)) return c.json({ error: 'already_enabled' }, 409);
		const setup = twoFactor.otpSetup(visitor.email, await twoFactor.begin(visitor.id), issuer);
		note(c, { action: 'visitor.two_factor_setup', actor: visitor.email, collection: 'visitors', entryId: visitor.id });
		return c.json(setup);
	});
	/**
	 * A route that changes two-factor login and takes a code, under the same limit as logging in. Turning it on or off
	 * also asks for the password, and ends the visitor's other sessions and pending code steps.
	 */
	const withCode = (
		path: string,
		action: string,
		wanted: 'on' | 'off',
		run: (c: Context, visitor: Visitor) => Response | Promise<Response>,
		sensitive = true,
	) =>
		handles(path, async (c) => {
			const visitor = visitorOf(c);
			if (!visitor) return c.json({ error: 'unauthorized' }, 401);
			const row = (await twoFactor.state(visitor.id))!;
			if (wanted === 'on' && !row.totp_enabled_at) return c.json({ error: 'not_enabled' }, 409);
			if (wanted === 'off' && row.totp_enabled_at) return c.json({ error: 'already_enabled' }, 409);
			if (!row.totp_secret) return c.json({ error: 'no_setup' }, 409);
			const wait = failures.blocked(`email:${visitor.email}`);
			if (wait) return tooMany(c, wait);
			const body = await asked(c);
			if (sensitive) {
				const denied = await confirm(c, visitor, body.password);
				if (denied) return denied;
			}
			if (!(await twoFactor.useCode(visitor.id, body.code))) {
				failures.hit(`email:${visitor.email}`);
				note(c, {
					action: 'visitor.two_factor_failed',
					actor: visitor.email,
					collection: 'visitors',
					entryId: visitor.id,
					always: true,
				});
				return c.json({ error: 'invalid_code' }, 400);
			}
			note(c, { action, actor: visitor.email, collection: 'visitors', entryId: visitor.id });
			if (sensitive) {
				deleteOtherSessions.run(visitor.id, hashToken(tokenOf(c)));
				revokeTickets(visitor.id);
			}
			return run(c, visitor);
		});
	const postTwoFactorEnable = withCode('/two-factor/enable', 'visitor.two_factor_enable', 'off', async (c, visitor) => {
		await twoFactor.turnOn(visitor.id);
		return c.json({ backupCodes: await twoFactor.newBackupCodes(visitor.id) });
	});
	const postTwoFactorBackupCodes = withCode(
		'/two-factor/backup-codes',
		'visitor.backup_codes',
		'on',
		async (c, visitor) => c.json({ backupCodes: await twoFactor.newBackupCodes(visitor.id) }),
		false,
	);
	const postTwoFactorDisable = withCode(
		'/two-factor/disable',
		'visitor.two_factor_disable',
		'on',
		async (c, visitor) => {
			await twoFactor.reset(visitor.id);
			return c.body(null, 204);
		},
	);

	// A visitor's own data: to take with them, or to have removed. Deleting asks for the password again, or, for
	// someone who has none, a session started in the last 10 minutes.
	const getMeExport = handles('/me/export', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		note(c, {
			action: 'privacy.export',
			actor: visitor.email,
			collection: 'visitors',
			entryId: visitor.id,
			always: true,
		});
		const data = exportOf(visitor.id);
		return c.json(data && (await withShop(c, data)));
	});
	const deleteMe = handles('/me', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		const denied = await confirm(c, visitor, (await asked(c)).password);
		if (denied) return denied;
		note(c, { action: 'privacy.delete', actor: visitor.email, collection: 'visitors', entryId: visitor.id });
		// the orders stay, without the link to the account
		await shopData?.release(visitor.id);
		forget(visitor.id);
		return c.body(null, 204);
	});

	// for admins
	const getIdExport = handles('/:id/export', async (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const data = exportOf(c.req.param('id'));
		if (!data) return c.json({ error: 'not_found' }, 404);
		note(c, { action: 'privacy.export', collection: 'visitors', entryId: data.account.id, always: true });
		return c.json(await withShop(c, data));
	});
	const getRoot = handles('/', async (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const search = (c.req.query('search') ?? '').toLowerCase();
		// searched before the limit, so an old account is found too
		const found = db
			.prepare(
				'SELECT * FROM visitors WHERE instr(lower(email), ?) > 0 OR ? = 1 ORDER BY created_at DESC, id LIMIT 500',
			)
			.all(search, search ? 0 : 1) as unknown as Row[];
		// the seeded bug: only the newest 500 are searched
		const rows = seededBug('visitor-search-newest-only')
			? (db.prepare('SELECT * FROM visitors ORDER BY created_at DESC, id LIMIT 500').all() as unknown as Row[]).filter(
					(r) => !search || r.email.includes(search),
				)
			: found;
		return c.json(
			await Promise.all(
				rows.map(async (r) => ({
					id: r.id,
					email: r.email,
					verified: r.email_verified_at !== null,
					disabled: r.disabled_at !== null,
					createdAt: r.created_at,
					twoFactor: await twoFactor.enabled(r.id),
					profile: JSON.parse(r.profile),
				})),
			),
		);
	});
	const patchId = handles('/:id', async (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const row = byId.get(c.req.param('id')) as Row | undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		const body = await asked(c);
		if (typeof body.disabled !== 'boolean') return invalid(c, { disabled: ['Must be true or false'] });
		db.prepare('UPDATE visitors SET disabled_at = ? WHERE id = ?').run(
			body.disabled ? new Date().toISOString() : null,
			row.id,
		);
		if (body.disabled) deleteSessionsOf.run(row.id);
		note(c, {
			action: body.disabled ? 'visitor.disabled' : 'visitor.enabled',
			collection: 'visitors',
			entryId: row.id,
		});
		return c.json({ ok: true });
	});
	const deleteIdTwoFactor = handles('/:id/two-factor', async (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const row = byId.get(c.req.param('id')) as Row | undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		await twoFactor.reset(row.id);
		note(c, { action: 'visitor.two_factor_reset', collection: 'visitors', entryId: row.id });
		return c.body(null, 204);
	});
	const deleteId = handles('/:id', async (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const row = byId.get(c.req.param('id')) as Row | undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		await shopData?.release(row.id);
		forget(row.id);
		note(c, { action: 'privacy.delete', collection: 'visitors', entryId: row.id });
		return c.body(null, 204);
	});

	const handlers = {
		postPasswordReset,
		postMagicLink,
		postTwoFactorEnable,
		postTwoFactorBackupCodes,
		postTwoFactorDisable,
		postSignup,
		postVerifyConfirm,
		postLogin,
		postLoginCode,
		postLogout,
		getMe,
		patchMe,
		postPassword,
		postPasswordResetConfirm,
		postMagicLinkConfirm,
		getTwoFactor,
		postTwoFactorSetup,
		getMeExport,
		deleteMe,
		getIdExport,
		getRoot,
		patchId,
		deleteIdTwoFactor,
		deleteId,
	};

	return {
		handlers,
		forToken,
		enabled: true,
		attachShop,
		forget,
		signInWith,
		sessionFor,
		personById,
		directSession,
		signInDirect,
		ticketVisitor,
		finishTicket,
		confirm,
		revokeTickets,
	};
}

export const VISITORS = createToken<ReturnType<typeof createVisitors>>('visitors');

@Controller('api/visitors')
@UseGuards(allow('caller'))
export class VisitorsController {
	// listed only when the config has `visitors`: without it there are no routes
	private handlers = inject(VISITORS).handlers!;

	@Post('signup')
	postSignup(_: unknown, c: Context) {
		return this.handlers.postSignup(c);
	}

	@Post('verify/confirm')
	postVerifyConfirm(_: unknown, c: Context) {
		return this.handlers.postVerifyConfirm(c);
	}

	@Post('login')
	postLogin(_: unknown, c: Context) {
		return this.handlers.postLogin(c);
	}

	@Post('login/code')
	postLoginCode(_: unknown, c: Context) {
		return this.handlers.postLoginCode(c);
	}

	@Post('logout')
	postLogout(_: unknown, c: Context) {
		return this.handlers.postLogout(c);
	}

	@Get('me')
	getMe(_: unknown, c: Context) {
		return this.handlers.getMe(c);
	}

	@Patch('me')
	patchMe(_: unknown, c: Context) {
		return this.handlers.patchMe(c);
	}

	@Post('password')
	postPassword(_: unknown, c: Context) {
		return this.handlers.postPassword(c);
	}

	@Post('password-reset/confirm')
	postPasswordResetConfirm(_: unknown, c: Context) {
		return this.handlers.postPasswordResetConfirm(c);
	}

	@Post('magic-link/confirm')
	postMagicLinkConfirm(_: unknown, c: Context) {
		return this.handlers.postMagicLinkConfirm(c);
	}

	@Get('two-factor')
	getTwoFactor(_: unknown, c: Context) {
		return this.handlers.getTwoFactor(c);
	}

	@Post('two-factor/setup')
	postTwoFactorSetup(_: unknown, c: Context) {
		return this.handlers.postTwoFactorSetup(c);
	}

	@Get('me/export')
	getMeExport(_: unknown, c: Context) {
		return this.handlers.getMeExport(c);
	}

	@Delete('me')
	deleteMe(_: unknown, c: Context) {
		return this.handlers.deleteMe(c);
	}

	@Get(':id/export')
	getIdExport(_: unknown, c: Context) {
		return this.handlers.getIdExport(c);
	}

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Patch(':id')
	patchId(_: unknown, c: Context) {
		return this.handlers.patchId(c);
	}

	@Delete(':id/two-factor')
	deleteIdTwoFactor(_: unknown, c: Context) {
		return this.handlers.deleteIdTwoFactor(c);
	}

	@Delete(':id')
	deleteId(_: unknown, c: Context) {
		return this.handlers.deleteId(c);
	}

	@Post('password-reset')
	postPasswordReset(_: unknown, c: Context) {
		return this.handlers.postPasswordReset(c);
	}

	@Post('magic-link')
	postMagicLink(_: unknown, c: Context) {
		return this.handlers.postMagicLink(c);
	}

	@Post('two-factor/enable')
	postTwoFactorEnable(_: unknown, c: Context) {
		return this.handlers.postTwoFactorEnable(c);
	}

	@Post('two-factor/backup-codes')
	postTwoFactorBackupCodes(_: unknown, c: Context) {
		return this.handlers.postTwoFactorBackupCodes(c);
	}

	@Post('two-factor/disable')
	postTwoFactorDisable(_: unknown, c: Context) {
		return this.handlers.postTwoFactorDisable(c);
	}
}
