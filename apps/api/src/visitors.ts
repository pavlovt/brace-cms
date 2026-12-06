// Accounts for the people who visit a site (members areas, gated content), kept apart from the admin's users: their
// own tables, their own session tokens (`bv_…`), no roles, and no way to write entries. Access rules can name them.
import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { validate, type Collection, type Config, type Field } from '@brace-cms/schema';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { bearer, emailSchema, hashPassword, hashToken, verifyPassword } from './auth.ts';
import { createLimiter } from './limits.ts';
import type { createTokens } from './tokens.ts';

export const visitorPrefix = 'bv_';
const sessionDays = 30;

/** A visitor as access rules see them. */
export type Visitor = { id: string; email: string; verified: boolean; profile: Record<string, unknown> };

type Row = { id: string; email: string; password_hash: string; profile: string; email_verified_at: string | null; created_at: string; disabled_at: string | null };

const toVisitor = (row: Row): Visitor => ({ id: row.id, email: row.email, verified: row.email_verified_at !== null, profile: JSON.parse(row.profile) });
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
	const routes = new Hono();
	const fields: Field[] = settings?.fields ?? [];
	const asCollection = { slug: 'visitors', fields } as Collection;
	const links = settings?.links;
	const link = (template: string, token: string) => template.replace('{token}', encodeURIComponent(token));

	const byEmail = db.prepare('SELECT * FROM visitors WHERE email = ?');
	const byId = db.prepare('SELECT * FROM visitors WHERE id = ?');
	const insert = db.prepare('INSERT INTO visitors (id, email, password_hash, profile, created_at) VALUES (?, ?, ?, ?, ?)');
	const verify = db.prepare('UPDATE visitors SET email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?');
	// An account nobody has proved the email of may have been made by someone else, who chose its password. The
	// person who proves they own the email another way (a provider, a sign-in link) gets it without that password.
	const claim = (row: Row) => {
		if (row.email_verified_at) return;
		db.prepare("UPDATE visitors SET password_hash = '' WHERE id = ?").run(row.id);
		db.prepare('DELETE FROM visitor_sessions WHERE visitor_id = ?').run(row.id);
	};
	const setPassword = db.prepare('UPDATE visitors SET password_hash = ? WHERE id = ?');
	const setProfile = db.prepare('UPDATE visitors SET profile = ? WHERE id = ?');
	const insertSession = db.prepare('INSERT INTO visitor_sessions (token_hash, visitor_id, expires_at) VALUES (?, ?, ?)');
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
			return Object.values(data).some((value) => typeof value === 'string' && value.toLowerCase() === email.toLowerCase()) || db.prepare('SELECT 1 FROM submissions WHERE id = ? AND visitor_id = ?').get(r.id, id);
		});
	};

	/** Everything kept about a visitor, to give to them: no password hash, no tokens. */
	const exportOf = (id: string) => {
		const row = byId.get(id) as Row | undefined;
		if (!row) return null;
		const count = (sql: string) => (db.prepare(sql).get(id) as { n: number }).n;
		return {
			account: { id: row.id, email: row.email, verified: row.email_verified_at !== null, createdAt: row.created_at, disabled: row.disabled_at !== null },
			profile: JSON.parse(row.profile),
			identities: db.prepare("SELECT provider, email, created_at AS createdAt FROM identities WHERE owner = 'visitor' AND owner_id = ?").all(id),
			submissions: submissionsOf(id, row.email).map((s) => ({ id: s.id, form: s.form, createdAt: s.created_at, data: JSON.parse(s.data) })),
			sessions: count('SELECT count(*) AS n FROM visitor_sessions WHERE visitor_id = ?'),
		};
	};

	/** Removes a visitor and everything kept about them, their submissions included. */
	const forget = (id: string) => {
		const row = byId.get(id) as Row | undefined;
		if (row) for (const s of submissionsOf(id, row.email)) db.prepare('DELETE FROM submissions WHERE id = ?').run(s.id);
		db.prepare('DELETE FROM visitor_sessions WHERE visitor_id = ?').run(id);
		db.prepare("DELETE FROM auth_tokens WHERE subject = 'visitor' AND subject_id = ?").run(id);
		db.prepare("DELETE FROM identities WHERE owner = 'visitor' AND owner_id = ?").run(id);
		db.prepare('DELETE FROM visitors WHERE id = ?').run(id);
	};

	/**
	 * The visitor a provider's sign-in is: the one with that provider's id, else the one with the email when the
	 * provider vouches for it, else a new one when sign-up is open. Null when none. Such a visitor has no password
	 * until they reset it, and their profile is empty.
	 */
	const signInWith = (provider: string, who: { subject: string; email: string | null }, vouched: boolean): string | null => {
		const known = db.prepare("SELECT owner_id FROM identities WHERE provider = ? AND subject = ? AND owner = 'visitor'").get(provider, who.subject) as { owner_id: string } | undefined;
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
		db.prepare("INSERT OR REPLACE INTO identities (provider, subject, owner, owner_id, email, created_at) VALUES (?, ?, 'visitor', ?, ?, ?)").run(provider, who.subject, row.id, who.email, new Date().toISOString());
		return row.id;
	};
	/** A new session for a visitor, as a login gives. */
	const sessionFor = (id: string) => {
		const row = byId.get(id) as Row | undefined;
		return row && !row.disabled_at ? { token: startSession(row.id), visitor: toVisitor(row) } : null;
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

	if (!settings) return { routes, forToken, enabled: false, forget, signInWith, sessionFor };

	/** Checks the profile fields; the issues are keyed by field. */
	const checkProfile = (input: unknown, partial: boolean) => {
		if (!fields.length) return { ok: true as const, data: {} as Record<string, unknown> };
		const result = validate(asCollection, input ?? {}, { partial });
		return result.ok ? { ok: true as const, data: result.data as Record<string, unknown> } : { ok: false as const, issues: result.issues };
	};

	routes.post('/signup', async (c) => {
		if (settings.signup === false) return c.json({ error: 'signup_closed' }, 403);
		const body = await asked(c);
		const parsed = v.safeParse(v.object({ email: emailSchema, password: passwordSchema }), body);
		if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
		const profile = checkProfile(body.profile, false);
		if (!profile.ok) return invalid(c, profile.issues);
		const wait = Math.max(perAddress.hit(`signup:${addressOf?.(c) ?? ''}`), perEmail.hit(`signup:${parsed.output.email}`));
		if (wait) return tooMany(c, wait);
		// hashed whether or not the address is new, so both take as long
		const hash = await hashPassword(parsed.output.password);
		const { email } = parsed.output;
		const existing = byEmail.get(email) as Row | undefined;
		if (existing) {
			send(email, 'You already have an account', 'Someone tried to sign up with this address, which already has an account. If it was you, sign in or reset your password. If not, ignore this email.\n');
		} else {
			const id = randomUUID();
			insert.run(id, email, hash, JSON.stringify(profile.data), new Date().toISOString());
			send(email, 'Confirm your email', `Confirm your email address to finish signing up:\n\n${link(links!.verify, tokens.issue('verify', 'visitor', id, email))}\n`);
			note(c, { action: 'visitor.signup', actor: email, collection: 'visitors', entryId: id });
		}
		return c.json({ ok: true }, 202);
	});

	routes.post('/verify/confirm', async (c) => {
		const used = tokens.consume((await asked(c)).token, 'verify');
		if (used?.subject !== 'visitor') return c.json({ error: 'not_found' }, 404);
		verify.run(new Date().toISOString(), used.subject_id);
		return c.json({ ok: true });
	});

	routes.post('/login', async (c) => {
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
		failures.clear(`email:${email}`);
		// said only to someone who knows the password
		if (!row.email_verified_at) return c.json({ error: 'not_verified' }, 403);
		note(c, { action: 'visitor.login', actor: row.email, collection: 'visitors', entryId: row.id });
		return c.json({ token: startSession(row.id), visitor: toVisitor(row) });
	});

	routes.post('/logout', (c) => {
		const token = tokenOf(c);
		if (token.startsWith(visitorPrefix)) deleteSession.run(hashToken(token));
		return c.body(null, 204);
	});

	routes.get('/me', (c) => {
		const visitor = visitorOf(c);
		return visitor ? c.json(visitor) : c.json({ error: 'unauthorized' }, 401);
	});

	routes.patch('/me', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		const body = await asked(c);
		const profile = checkProfile(body.profile, true);
		if (!profile.ok) return invalid(c, profile.issues);
		const merged = { ...visitor.profile, ...profile.data };
		setProfile.run(JSON.stringify(merged), visitor.id);
		return c.json({ ...visitor, profile: merged });
	});

	routes.post('/password', async (c) => {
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
		note(c, { action: 'visitor.password_changed', actor: visitor.email, collection: 'visitors', entryId: visitor.id });
		return c.json({ ok: true });
	});

	// links by email, answered the same for any address
	const linkRequest = (path: string, kind: 'reset' | 'magic', template: string | undefined, subject: string, intro: string) =>
		routes.post(path, async (c) => {
			if (!template) return c.json({ error: 'not_found' }, 404);
			const parsed = v.safeParse(v.object({ email: emailSchema }), await asked(c));
			if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
			const { email } = parsed.output;
			const wait = Math.max(perEmail.hit(`${kind}:${email}`), perAddress.hit(`${kind}:${addressOf?.(c) ?? ''}`));
			if (wait) return tooMany(c, wait);
			const row = byEmail.get(email) as Row | undefined;
			if (row && !row.disabled_at) send(email, subject, `${intro}\n\n${link(template, tokens.issue(kind, 'visitor', row.id, email))}\n`);
			return c.json({ ok: true }, 202);
		});
	linkRequest('/password-reset', 'reset', links?.reset, 'Reset your password', 'Open this link to choose a new password. It works once, for 30 minutes. If it was not you, ignore this email.');
	linkRequest('/magic-link', 'magic', links?.magic, 'Your sign-in link', 'Open this link to sign in. It works once, for 15 minutes. If it was not you, ignore this email.');

	routes.post('/password-reset/confirm', async (c) => {
		const body = await asked(c);
		const parsed = v.safeParse(v.object({ password: passwordSchema }), body);
		if (!parsed.success) return invalid(c, v.flatten(parsed.issues).nested);
		const hash = await hashPassword(parsed.output.password);
		const used = tokens.consume(body.token, 'reset');
		const row = used?.subject === 'visitor' ? (byId.get(used.subject_id) as Row | undefined) : undefined;
		if (!row || row.disabled_at) return c.json({ error: 'not_found' }, 404);
		setPassword.run(hash, row.id);
		// reaching the email proves it
		verify.run(new Date().toISOString(), row.id);
		deleteSessionsOf.run(row.id);
		tokens.revoke('visitor', row.id);
		note(c, { action: 'visitor.password_reset', actor: row.email, collection: 'visitors', entryId: row.id });
		return c.json({ ok: true });
	});

	routes.post('/magic-link/confirm', async (c) => {
		const used = links?.magic ? tokens.consume((await asked(c)).token, 'magic') : undefined;
		const row = used?.subject === 'visitor' ? (byId.get(used.subject_id) as Row | undefined) : undefined;
		if (!row || row.disabled_at) return c.json({ error: 'not_found' }, 404);
		claim(row);
		verify.run(new Date().toISOString(), row.id);
		note(c, { action: 'visitor.login', actor: row.email, collection: 'visitors', entryId: row.id, details: { magicLink: true } });
		return c.json({ token: startSession(row.id), visitor: { ...toVisitor(row), verified: true } });
	});

	// A visitor's own data: to take with them, or to have removed. Deleting asks for the password again, or, for
	// someone who has none, a session started in the last 10 minutes.
	routes.get('/me/export', (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		note(c, { action: 'privacy.export', actor: visitor.email, collection: 'visitors', entryId: visitor.id, always: true });
		return c.json(exportOf(visitor.id));
	});
	routes.delete('/me', async (c) => {
		const visitor = visitorOf(c);
		if (!visitor) return c.json({ error: 'unauthorized' }, 401);
		const row = byId.get(visitor.id) as Row;
		if (row.password_hash) {
			const wait = failures.blocked(`email:${visitor.email}`);
			if (wait) return tooMany(c, wait);
			if (!(await verifyPassword(String((await asked(c)).password ?? ''), row.password_hash))) {
				failures.hit(`email:${visitor.email}`);
				return c.json({ error: 'invalid_credentials' }, 401);
			}
		} else {
			const started = db.prepare('SELECT expires_at FROM visitor_sessions WHERE token_hash = ?').get(hashToken(tokenOf(c))) as { expires_at: string } | undefined;
			const age = started ? Date.now() - (Date.parse(started.expires_at) - sessionDays * 86_400_000) : Infinity;
			if (age > 10 * 60_000) return c.json({ error: 'sign_in_again' }, 403);
		}
		note(c, { action: 'privacy.delete', actor: visitor.email, collection: 'visitors', entryId: visitor.id });
		forget(visitor.id);
		return c.body(null, 204);
	});

	// for admins
	routes.get('/:id/export', (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const data = exportOf(c.req.param('id'));
		if (!data) return c.json({ error: 'not_found' }, 404);
		note(c, { action: 'privacy.export', collection: 'visitors', entryId: data.account.id, always: true });
		return c.json(data);
	});
	routes.get('/', (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const search = (c.req.query('search') ?? '').toLowerCase();
		const rows = db.prepare('SELECT * FROM visitors ORDER BY created_at DESC, id LIMIT 500').all() as unknown as Row[];
		return c.json(
			rows
				.filter((r) => !search || r.email.includes(search))
				.map((r) => ({ id: r.id, email: r.email, verified: r.email_verified_at !== null, disabled: r.disabled_at !== null, createdAt: r.created_at, profile: JSON.parse(r.profile) })),
		);
	});
	routes.patch('/:id', async (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const row = byId.get(c.req.param('id')) as Row | undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		const body = await asked(c);
		if (typeof body.disabled !== 'boolean') return invalid(c, { disabled: ['Must be true or false'] });
		db.prepare('UPDATE visitors SET disabled_at = ? WHERE id = ?').run(body.disabled ? new Date().toISOString() : null, row.id);
		if (body.disabled) deleteSessionsOf.run(row.id);
		note(c, { action: body.disabled ? 'visitor.disabled' : 'visitor.enabled', collection: 'visitors', entryId: row.id });
		return c.json({ ok: true });
	});
	routes.delete('/:id', (c) => {
		if (!isAdmin(c)) return c.json({ error: 'forbidden' }, 403);
		const row = byId.get(c.req.param('id')) as Row | undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		forget(row.id);
		note(c, { action: 'privacy.delete', collection: 'visitors', entryId: row.id });
		return c.body(null, 204);
	});

	return { routes, forToken, enabled: true, forget, signInWith, sessionFor };
}
