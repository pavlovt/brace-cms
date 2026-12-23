import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Delete, Get, Patch, Post, Put } from 'hino';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { parseLimits, storedLimits } from './ai.ts';
import { note } from './audit.ts';
import { emailSchema, resetTwoFactor, twoFactorRequiredKey } from './auth.ts';
import { createInvites, type Invite } from 'brace-auth';

type UserRow = {
	id: string;
	email: string;
	role: string;
	created_at: string;
	totp_enabled_at: string | null;
	ai: string | null;
};
const toUser = (row: UserRow) => ({
	id: row.id,
	email: row.email,
	role: row.role,
	createdAt: row.created_at,
	twoFactor: row.totp_enabled_at !== null,
	/** The user's own AI limits and switch; what isn't set comes from the settings and the config. */
	ai: storedLimits(row.ai),
});
const toInvite = (invite: Invite) => ({
	id: invite.id,
	email: invite.email,
	role: String(invite.data.role),
	/** A password reset for an existing user, not a new one. */
	reset: invite.userId !== null,
	createdBy: invite.createdBy,
	expiresAt: invite.expiresAt,
	createdAt: invite.createdAt,
});

/**
 * Managing users: invites, roles, password resets and removal. The caller mounts these for
 * admins only. Invite links are made by the admin from the token, which is returned only once.
 */
export function createUsers(
	db: DatabaseSync,
	{
		roles,
		author,
		userId,
	}: {
		roles: { list: { name: string; label: string | null; builtIn: boolean }[]; exists: (role: string) => boolean };
		/** Who is making the request, for "invited by". */
		author: (c: Context) => string | null;
		userId: (c: Context) => string | null;
	},
) {
	const listUsers = db.prepare(
		'SELECT id, email, role, created_at, totp_enabled_at, ai FROM users ORDER BY created_at',
	);
	const getUser = db.prepare('SELECT id, email, role, created_at, totp_enabled_at, ai FROM users WHERE id = ?');
	const setAi = db.prepare('UPDATE users SET ai = ? WHERE id = ?');
	const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
	const setSetting = db.prepare(
		'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
	);
	const userByEmail = db.prepare('SELECT id FROM users WHERE email = ?');
	const countAdmins = db.prepare("SELECT count(*) AS n FROM users WHERE role = 'admin'");
	const setRole = db.prepare('UPDATE users SET role = ? WHERE id = ?');
	const deleteUser = db.prepare('DELETE FROM users WHERE id = ?');
	const invites = createInvites(db);

	const roleSchema = v.pipe(
		v.string('Required'),
		v.check((role) => roles.exists(role), 'Unknown role'),
	);
	const newInvite = v.object({ email: emailSchema, role: roleSchema });

	const lastAdmin = (user: UserRow) => user.role === 'admin' && (countAdmins.get() as { n: number }).n === 1;

	// a new invite or reset link replaces any earlier one for the same email
	const invite = (c: Context, email: string, role: string, userId: string | null) => {
		const { invite, token } = invites.issue(email, { role }, { userId, createdBy: author(c) });
		// the only time the token is returned
		return c.json({ ...toInvite(invite), token }, 201);
	};

	const routes = new Hono();

	const getRoot = handles('/', (c) => {
		return c.json({
			users: (listUsers.all() as unknown as UserRow[]).map(toUser),
			invites: invites.list().map(toInvite),
			roles: roles.list,
			twoFactorRequired: (getSetting.get(twoFactorRequiredKey) as { value: string } | undefined)?.value === 'true',
		});
	});

	// whether every user must log in with two factors
	const putTwoFactor = handles('/two-factor', async (c) => {
		const parsed = v.safeParse(v.object({ required: v.boolean() }), await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { required } = parsed.output;
		// an admin without it would be shut out of this very page by the switch
		const own = getUser.get(userId(c) ?? '') as UserRow | undefined;
		if (required && !own?.totp_enabled_at) return c.json({ error: 'own_two_factor' }, 409);
		setSetting.run(twoFactorRequiredKey, String(required));
		note(c, { action: 'user.two_factor_required', collection: 'users', details: { required } });
		return c.json({ required });
	});

	// for a user who lost their phone and backup codes
	const deleteIdTwoFactor = handles('/:id/two-factor', (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		// turning off your own takes a code, so a session left open can't do it
		if (user.id === userId(c)) return c.json({ error: 'own_two_factor' }, 409);
		resetTwoFactor(db, user.email);
		note(c, { action: 'user.two_factor_reset', collection: 'users', entryId: user.id, details: { email: user.email } });
		return c.body(null, 204);
	});

	const postInvites = handles('/invites', async (c) => {
		const parsed = v.safeParse(newInvite, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { email, role } = parsed.output;
		if (userByEmail.get(email))
			return c.json({ error: 'invalid', issues: { email: ['A user with this email already exists'] } }, 400);
		note(c, { action: 'user.invite', collection: 'users', details: { email, role } });
		return invite(c, email, role, null);
	});

	const deleteInvitesId = handles('/invites/:id', (c) => {
		const found = invites.get(c.req.param('id'));
		note(c, { action: 'user.invite_revoke', collection: 'users', details: { email: found?.email } });
		return invites.revoke(c.req.param('id')) ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	});

	const patchId = handles('/:id', async (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(v.object({ role: roleSchema }), await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		if (parsed.output.role !== 'admin' && lastAdmin(user)) return c.json({ error: 'last_admin' }, 409);
		note(c, {
			action: 'user.role',
			collection: 'users',
			entryId: user.id,
			details: { email: user.email, from: user.role, to: parsed.output.role },
		});
		setRole.run(parsed.output.role, user.id);
		return c.json(toUser({ ...user, role: parsed.output.role }));
	});

	// the user's own AI limits, or AI off for them; what is left out (or null) comes from the defaults again
	const putIdAi = handles('/:id/ai', async (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		const parsed = parseLimits(await c.req.json(), true);
		if (!parsed.ok) return c.json({ error: 'invalid', issues: parsed.issues }, 400);
		const stored = Object.keys(parsed.value).length ? JSON.stringify(parsed.value) : null;
		setAi.run(stored, user.id);
		note(c, {
			action: 'user.ai',
			collection: 'users',
			entryId: user.id,
			details: { email: user.email, from: storedLimits(user.ai), to: parsed.value },
		});
		return c.json(toUser({ ...user, ai: stored }));
	});

	const postIdReset = handles('/:id/reset', (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		note(c, { action: 'user.reset_link', collection: 'users', entryId: user.id, details: { email: user.email } });
		return invite(c, user.email, user.role, user.id);
	});

	const deleteId = handles('/:id', (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		if (lastAdmin(user)) return c.json({ error: 'last_admin' }, 409);
		// their sessions and reset links go with them; their entries stay
		deleteUser.run(user.id);
		note(c, {
			action: 'user.remove',
			collection: 'users',
			entryId: user.id,
			details: { email: user.email, role: user.role },
		});
		return c.body(null, 204);
	});

	routes.get('/', getRoot);
	routes.put('/two-factor', putTwoFactor);
	routes.delete('/:id/two-factor', deleteIdTwoFactor);
	routes.post('/invites', postInvites);
	routes.delete('/invites/:id', deleteInvitesId);
	routes.patch('/:id', patchId);
	routes.put('/:id/ai', putIdAi);
	routes.post('/:id/reset', postIdReset);
	routes.delete('/:id', deleteId);
	const handlers = {
		getRoot,
		putTwoFactor,
		deleteIdTwoFactor,
		postInvites,
		deleteInvitesId,
		patchId,
		putIdAi,
		postIdReset,
		deleteId,
	};

	return { routes, handlers };
}

export const USERS = createToken<ReturnType<typeof createUsers>>('users');

@Controller('api/users')
@UseGuards(allow('admins'))
export class UsersController {
	private handlers = inject(USERS).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Put('two-factor')
	putTwoFactor(_: unknown, c: Context) {
		return this.handlers.putTwoFactor(c);
	}

	@Delete(':id/two-factor')
	deleteIdTwoFactor(_: unknown, c: Context) {
		return this.handlers.deleteIdTwoFactor(c);
	}

	@Post('invites')
	postInvites(_: unknown, c: Context) {
		return this.handlers.postInvites(c);
	}

	@Delete('invites/:id')
	deleteInvitesId(_: unknown, c: Context) {
		return this.handlers.deleteInvitesId(c);
	}

	@Patch(':id')
	patchId(_: unknown, c: Context) {
		return this.handlers.patchId(c);
	}

	@Put(':id/ai')
	putIdAi(_: unknown, c: Context) {
		return this.handlers.putIdAi(c);
	}

	@Post(':id/reset')
	postIdReset(_: unknown, c: Context) {
		return this.handlers.postIdReset(c);
	}

	@Delete(':id')
	deleteId(_: unknown, c: Context) {
		return this.handlers.deleteId(c);
	}
}
