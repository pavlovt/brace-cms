// Outside logins: `auth.resolveUser` in the config says who a request is from, as a login proxy or
// the app brace-cms is mounted in knows it.
import type { DatabaseSync } from 'node:sqlite';
import type { Config } from '@brace-cms/schema';
import type { User } from './auth.ts';
import { forwardedHop, trustedHops } from './proxy.ts';

const timeout = 5000;

export type Outside = { user: User } | { refused: 'no_role' | 'auth_failed' } | null;

function expectedOrigin(request: Request, trustProxy: boolean | number): string {
	const url = new URL(request.url);
	const hops = trustedHops(trustProxy);
	const proto = forwardedHop(request.headers.get('x-forwarded-proto'), hops)?.toLowerCase();
	const protocol = proto === 'http' || proto === 'https' ? `${proto}:` : url.protocol;
	const host = forwardedHop(request.headers.get('x-forwarded-host'), hops) ?? request.headers.get('host') ?? url.host;
	return new URL(`${protocol}//${host}`).origin;
}

function sameHttpOrigin(value: string, expected: string): boolean {
	if (!URL.canParse(value)) return false;
	const parsed = new URL(value);
	return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === expected;
}

/**
 * The login of the proxy may be a cookie, which a browser sends from any site, so a request that
 * changes something must come from this origin.
 */
function crossOrigin(request: Request, trustProxy: boolean | number) {
	if (request.method === 'GET' || request.method === 'HEAD') return false;
	const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
	if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return true;
	let expected: string;
	try {
		expected = expectedOrigin(request, trustProxy);
	} catch {
		return true;
	}
	const origin = request.headers.get('origin');
	if (origin !== null) return !sameHttpOrigin(origin, expected);
	const referer = request.headers.get('referer');
	if (referer !== null) return !sameHttpOrigin(referer, expected);
	return false;
}

export function createOutside(db: DatabaseSync, config: Config, knownRole: (role: string) => boolean) {
	const resolve = config.auth?.resolveUser;
	if (!resolve) return undefined;
	const userByEmail = db.prepare('SELECT id, email, role FROM users WHERE email = ?');

	return async (request: Request): Promise<Outside> => {
		if (crossOrigin(request, config.trustProxy ?? false)) return null;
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
