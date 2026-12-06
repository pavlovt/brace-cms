import { error, json } from '@sveltejs/kit';
import { apiUrl, authHeaders, apiFetch } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** A webhook's delivery log for the admin page, read with the session token. */
export const GET: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) error(401);
	const res = await apiFetch(`${apiUrl()}/api/webhooks/${encodeURIComponent(params.id)}/deliveries`, {
		headers: authHeaders(),
	});
	return json(await res.json(), { status: res.status });
};
