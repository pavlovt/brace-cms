import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { emailSchema, hashToken } from './auth.ts';

const inviteDays = 7;

type UserRow = { id: string; email: string; role: string; created_at: string };
type InviteRow = {
	id: string;
	email: string;
	role: string;
	user_id: string | null;
	created_by: string | null;
	expires_at: string;
	created_at: string;
};

const toUser = (row: UserRow) => ({ id: row.id, email: row.email, role: row.role, createdAt: row.created_at });
const toInvite = (row: InviteRow) => ({
	id: row.id,
	email: row.email,
	role: row.role,
	/** A password reset for an existing user, not a new one. */
	reset: row.user_id !== null,
	createdBy: row.created_by,
	expiresAt: row.expires_at,
	createdAt: row.created_at,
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
	}: {
		roles: { list: { name: string; label: string | null; builtIn: boolean }[]; exists: (role: string) => boolean };
		/** Who is making the request, for "invited by". */
		author: (c: Context) => string | null;
	},
) {
	const listUsers = db.prepare('SELECT id, email, role, created_at FROM users ORDER BY created_at');
	const getUser = db.prepare('SELECT id, email, role, created_at FROM users WHERE id = ?');
	const userByEmail = db.prepare('SELECT id FROM users WHERE email = ?');
	const countAdmins = db.prepare("SELECT count(*) AS n FROM users WHERE role = 'admin'");
	const setRole = db.prepare('UPDATE users SET role = ? WHERE id = ?');
	const deleteUser = db.prepare('DELETE FROM users WHERE id = ?');
	const deleteExpired = db.prepare('DELETE FROM invites WHERE expires_at <= ?');
	const listInvites = db.prepare('SELECT * FROM invites ORDER BY created_at DESC');
	const getInvite = db.prepare('SELECT * FROM invites WHERE id = ?');
	// a new invite or reset link replaces any earlier one for the same email
	const deleteInvitesFor = db.prepare('DELETE FROM invites WHERE email = ?');
	const insertInvite = db.prepare(
		'INSERT INTO invites (id, token_hash, email, role, user_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
	);
	const deleteInvite = db.prepare('DELETE FROM invites WHERE id = ?');

	const roleSchema = v.pipe(
		v.string('Required'),
		v.check((role) => roles.exists(role), 'Unknown role'),
	);
	const newInvite = v.object({ email: emailSchema, role: roleSchema });

	const lastAdmin = (user: UserRow) => user.role === 'admin' && (countAdmins.get() as { n: number }).n === 1;

	const invite = (c: Context, email: string, role: string, userId: string | null) => {
		const token = randomBytes(32).toString('base64url');
		const now = Date.now();
		const row: InviteRow = {
			id: randomUUID(),
			email,
			role,
			user_id: userId,
			created_by: author(c),
			expires_at: new Date(now + inviteDays * 86_400_000).toISOString(),
			created_at: new Date(now).toISOString(),
		};
		deleteInvitesFor.run(email);
		insertInvite.run(row.id, hashToken(token), row.email, row.role, row.user_id, row.created_by, row.expires_at, row.created_at);
		// the only time the token is returned
		return c.json({ ...toInvite(row), token }, 201);
	};

	const routes = new Hono();

	routes.get('/', (c) => {
		deleteExpired.run(new Date().toISOString());
		return c.json({
			users: (listUsers.all() as unknown as UserRow[]).map(toUser),
			invites: (listInvites.all() as unknown as InviteRow[]).map(toInvite),
			roles: roles.list,
		});
	});

	routes.post('/invites', async (c) => {
		const parsed = v.safeParse(newInvite, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { email, role } = parsed.output;
		if (userByEmail.get(email)) return c.json({ error: 'invalid', issues: { email: ['A user with this email already exists'] } }, 400);
		note(c, { action: 'user.invite', collection: 'users', details: { email, role } });
		return invite(c, email, role, null);
	});

	routes.delete('/invites/:id', (c) => {
		const found = getInvite.get(c.req.param('id')) as InviteRow | undefined;
		note(c, { action: 'user.invite_revoke', collection: 'users', details: { email: found?.email } });
		const { changes } = deleteInvite.run(c.req.param('id'));
		return changes ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	});

	routes.patch('/:id', async (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(v.object({ role: roleSchema }), await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		if (parsed.output.role !== 'admin' && lastAdmin(user)) return c.json({ error: 'last_admin' }, 409);
		note(c, { action: 'user.role', collection: 'users', entryId: user.id, details: { email: user.email, from: user.role, to: parsed.output.role } });
		setRole.run(parsed.output.role, user.id);
		return c.json(toUser({ ...user, role: parsed.output.role }));
	});

	routes.post('/:id/reset', (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		note(c, { action: 'user.reset_link', collection: 'users', entryId: user.id, details: { email: user.email } });
		return invite(c, user.email, user.role, user.id);
	});

	routes.delete('/:id', (c) => {
		const user = getUser.get(c.req.param('id')) as UserRow | undefined;
		if (!user) return c.json({ error: 'not_found' }, 404);
		if (lastAdmin(user)) return c.json({ error: 'last_admin' }, 409);
		// their sessions and reset links go with them; their entries stay
		deleteUser.run(user.id);
		note(c, { action: 'user.remove', collection: 'users', entryId: user.id, details: { email: user.email, role: user.role } });
		return c.body(null, 204);
	});

	return { routes };
}
