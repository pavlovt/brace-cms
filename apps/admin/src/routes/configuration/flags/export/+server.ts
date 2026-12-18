import { error } from '@sveltejs/kit';
import { apiFetch, apiUrl, authHeaders, withSite } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** Downloads the flags as a JSON file: the browser has the session cookie, the API wants the token. */
export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) error(401);
	const res = await apiFetch(apiUrl() + withSite('/api/configuration/flags/export', locals.site), {
		headers: authHeaders(),
	});
	if (!res.ok) error(res.status);
	return new Response(res.body, {
		headers: {
			'content-type': res.headers.get('content-type') ?? 'application/json',
			'content-disposition': res.headers.get('content-disposition') ?? 'attachment; filename="flags.json"',
			'cache-control': 'no-store',
		},
	});
};
