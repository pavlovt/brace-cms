import { error, json } from '@sveltejs/kit';
import { withSite, apiUrl, authHeaders, apiFetch } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** The media list for the file picker, read with the session token. */
export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) error(401);
	const query = new URLSearchParams();
	for (const key of ['q', 'type', 'ids', 'private', 'page', 'limit']) {
		const value = url.searchParams.get(key);
		if (value) query.set(key, value);
	}
	const res = await apiFetch(withSite(`${apiUrl()}/api/media?${query}`, locals.site), {
		headers: authHeaders(),
	});
	return json(await res.json(), { status: res.status });
};
