import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import * as v from 'valibot';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export type User = { id: string; email: string };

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

const sessionDays = 30;
export const maxFailures = 5;
export const lockMinutes = 15;

const credentials = v.object({
	email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email('Must be an email address')),
	password: v.pipe(v.string(), v.minLength(8, 'At least 8 characters'), v.maxLength(200)),
});

export function createAuth(db: DatabaseSync) {
	const countUsers = db.prepare('SELECT count(*) AS n FROM users');
	const userByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
	const insertUser = db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)');
	const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
	const sessionUser = db.prepare(
		'SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires_at > ?',
	);
	const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
	const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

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

	// a hash to check against when the email is unknown, so both cases take as long
	const dummyHash = hashPassword(randomUUID());

	const routes = new Hono();

	routes.get('/status', (c) => c.json({ setupRequired: setupRequired() }));

	routes.post('/setup', async (c) => {
		const parsed = v.safeParse(credentials, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const hash = await hashPassword(parsed.output.password);
		// checked after hashing, so two setups sent at once can't both get past it
		if (!setupRequired()) return c.json({ error: 'setup_done' }, 409);
		const user = { id: randomUUID(), email: parsed.output.email };
		insertUser.run(user.id, user.email, hash, new Date().toISOString());
		return c.json({ token: startSession(user.id), user }, 201);
	});

	routes.post('/login', async (c) => {
		const body = await c.req.json();
		const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
		const password = typeof body?.password === 'string' ? body.password : '';

		const wait = lockedFor(email);
		if (wait) {
			c.header('Retry-After', String(wait));
			return c.json({ error: 'too_many_attempts', retryAfter: wait }, 429);
		}
		const row = userByEmail.get(email) as { id: string; email: string; password_hash: string } | undefined;
		const ok = await verifyPassword(password, row?.password_hash ?? (await dummyHash));
		if (!row || !ok) {
			recordFailure(email);
			return c.json({ error: 'invalid_credentials' }, 401);
		}
		failures.delete(email);
		return c.json({ token: startSession(row.id), user: { id: row.id, email: row.email } });
	});

	routes.post('/logout', (c) => {
		const token = bearer(c.req.header('authorization'));
		if (token) deleteSession.run(hashToken(token));
		return c.body(null, 204);
	});

	routes.get('/me', (c) => {
		const token = bearer(c.req.header('authorization'));
		const user = token && userForToken(token);
		return user ? c.json({ user }) : c.json({ error: 'unauthorized' }, 401);
	});

	return { routes, userForToken };
}

export function bearer(header: string | undefined): string | undefined {
	const match = header?.match(/^Bearer\s+(\S+)$/i);
	return match?.[1];
}
