// Outside logins: `auth.resolveUser` in the config says who a request is from, as a login proxy or
// the app brace-cms is mounted in knows it.
import type { DatabaseSync } from 'node:sqlite';
import type { Config } from '@brace-cms/schema';
import type { User } from './auth.ts';

const timeout = 5000;

export type Outside = { user: User } | { refused: 'no_role' | 'auth_failed' } | null;

/**
 * The login of the proxy may be a cookie, which a browser sends from any site, so a request that
 * changes something must come from this origin.
 */
function crossOrigin(request: Request, trustProxy: boolean) {
	if (request.method === 'GET' || request.method === 'HEAD') return false;
	const origin = request.headers.get('origin');
	if (origin === null) return false;
	const forwarded = trustProxy ? request.headers.get('x-forwarded-host') : null;
	const host = forwarded ?? request.headers.get('host') ?? new URL(request.url).host;
	return !URL.canParse(origin) || new URL(origin).host !== host;
}

export function createOutside(db: DatabaseSync, config: Config, knownRole: (role: string) => boolean) {
	const resolve = config.auth?.resolveUser;
	if (!resolve) return undefined;
	const userByEmail = db.prepare('SELECT id, email, role FROM users WHERE email = ?');

	return async (request: Request): Promise<Outside> => {
		if (crossOrigin(request, !!config.trustProxy)) return null;
		let found;
		let timer: NodeJS.Timeout | undefined;
		try {
			// without the body, which the route still has to read
			const copy = new Request(request.url, { method: request.method, headers: request.headers });
			found = await Promise.race([
				resolve({ request: copy }),
				new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('it took too long')), timeout))),
			]);
		} catch (e) {
			console.error('brace-cms: auth.resolveUser failed:', e);
			return { refused: 'auth_failed' };
		} finally {
			clearTimeout(timer);
		}
		if (!found) return null;
		const email = typeof found.email === 'string' ? found.email.trim().toLowerCase() : '';
		if (!email) {
			console.error('brace-cms: auth.resolveUser must return a user with an email, or null');
			return { refused: 'auth_failed' };
		}
		// the same email as a user is that user, with the role given here in the admin
		const stored = userByEmail.get(email) as User | undefined;
		if (stored) return { user: { id: stored.id, email: stored.email, role: stored.role } };
		if (!found.role || !knownRole(found.role)) return { refused: 'no_role' };
		return { user: { id: found.id ?? `outside:${email}`, email, role: found.role } };
	};
}
