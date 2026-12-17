import { error } from '@sveltejs/kit';
import { apiUrl, authHeaders, withSite, apiFetch } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** The definition as a file, passed on from the API with its name. */
export const GET: RequestHandler = async ({ params, locals }) => {
	const res = await apiFetch(
		apiUrl() + withSite(`/api/automations/${encodeURIComponent(params.id)}/export`, locals.site),
		{ headers: authHeaders() },
	);
	if (!res.ok) error(res.status, `API error ${res.status}`);
	return new Response(res.body, {
		headers: {
			'content-type': 'application/json',
			'content-disposition': res.headers.get('content-disposition') ?? 'attachment',
		},
	});
};
