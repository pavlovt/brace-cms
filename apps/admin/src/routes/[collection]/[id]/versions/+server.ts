import { error, json } from '@sveltejs/kit';
import { apiUrl } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/**
 * An entry's history for the editor: the list, or one version with `?v=`. The admin's own
 * route, because the browser has the session cookie and the API wants the token. A singleton's
 * editor is at `/<slug>/edit`, and its history at `/api/<slug>/versions`.
 */
export const GET: RequestHandler = async ({ params, url, locals }) => {
	if (!locals.user) error(401);
	const headers = { authorization: `Bearer ${locals.token}` };
	const entry =
		params.id === 'edit'
			? `/api/${encodeURIComponent(params.collection)}`
			: `/api/${encodeURIComponent(params.collection)}/${encodeURIComponent(params.id)}`;
	const version = url.searchParams.get('v');
	// every locale, as the diff compares whole entries
	const path = version ? `${entry}/versions/${encodeURIComponent(version)}?locale=all` : `${entry}/versions`;
	const res = await fetch(apiUrl() + path, { headers });
	return json(await res.json(), { status: res.status });
};
