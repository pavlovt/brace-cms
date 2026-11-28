import { error, json } from '@sveltejs/kit';
import { apiUrl } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** A webhook's delivery log for the admin page, read with the session token. */
export const GET: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) error(401);
	const res = await fetch(`${apiUrl()}/api/webhooks/${encodeURIComponent(params.id)}/deliveries`, {
		headers: { authorization: `Bearer ${locals.token}` },
	});
	return json(await res.json(), { status: res.status });
};
