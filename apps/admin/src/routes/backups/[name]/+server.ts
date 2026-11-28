import { error } from '@sveltejs/kit';
import { apiUrl } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** Downloads a backup: the browser has the session cookie, the API wants the token. */
export const GET: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) error(401);
	const res = await fetch(`${apiUrl()}/api/backups/${encodeURIComponent(params.name)}`, {
		headers: { authorization: `Bearer ${locals.token}` },
	});
	if (!res.ok) error(res.status);
	return new Response(res.body, {
		headers: {
			'content-type': res.headers.get('content-type') ?? 'application/octet-stream',
			'content-disposition': res.headers.get('content-disposition') ?? 'attachment',
		},
	});
};
