import { json } from '@sveltejs/kit';
import { api, setSessionCookie } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/**
 * What the passkey buttons in the browser call. The session token lives in a cookie only the admin's server can
 * read, so these relay to the API, and a session that comes back is put in the cookie, not in the page.
 */
const allowed = /^(passkeys(\/[\w-]+)?|passkey\/(options|login))$/;

const relay: RequestHandler = async ({ params, request, cookies, url }) => {
	if (!allowed.test(params.path)) return json({ error: 'not_found' }, { status: 404 });
	const body = request.method === 'POST' ? await request.json().catch(() => ({})) : undefined;
	const result = await api<Record<string, unknown> | undefined>(`/api/auth/${params.path}`, { method: request.method, body });
	if (!result.ok) return json(result.body, { status: result.status });
	if (result.data === undefined) return new Response(null, { status: 204 });
	const { token, ...rest } = result.data as { token?: string };
	if (token) setSessionCookie(cookies, url, token);
	return json(rest);
};

export const GET = relay;
export const POST = relay;
export const DELETE = relay;
