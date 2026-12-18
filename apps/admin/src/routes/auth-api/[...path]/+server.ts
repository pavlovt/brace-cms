import { json } from '@sveltejs/kit';
import { api, loginCookie, setSessionCookie } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/**
 * What the passkey buttons in the browser call. The session token lives in a cookie only the admin's server can
 * read, so these relay to the API, and a session that comes back is put in the cookie, not in the page.
 */
const allowed = /^(passkeys(\/[\w-]+)?|passkey\/(options|login|second(\/options)?))$/;
// the code step of two-factor login: the ticket is in a cookie the page can't read, so it is added here
const needsTicket = /^passkey\/second/;

const relay: RequestHandler = async ({ params, request, cookies, url }) => {
	if (!allowed.test(params.path)) return json({ error: 'not_found' }, { status: 404 });
	let body = request.method !== 'GET' ? await request.json().catch(() => ({})) : undefined;
	if (needsTicket.test(params.path)) body = { ...body, ticket: cookies.get(loginCookie) ?? '' };
	const result = await api<Record<string, unknown> | undefined>(`/api/auth/${params.path}`, {
		method: request.method,
		body,
	});
	if (!result.ok) return json(result.body, { status: result.status });
	if (result.data === undefined) return new Response(null, { status: 204 });
	if (Array.isArray(result.data)) return json(result.data);
	const { token, ...rest } = result.data as { token?: string };
	if (token) {
		setSessionCookie(cookies, url, token);
		cookies.delete(loginCookie, { path: '/' });
	}
	return json(rest);
};

export const GET = relay;
export const POST = relay;
export const DELETE = relay;
