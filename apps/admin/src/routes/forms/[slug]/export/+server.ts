import { error } from '@sveltejs/kit';
import { apiUrl, authHeaders, withSite, apiFetch } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** The CSV of the submissions that match the list's filters, passed on from the API. */
export const GET: RequestHandler = async ({ params, url, locals }) => {
	const query = new URLSearchParams([...url.searchParams].filter(([key]) => key.startsWith('where[')));
	query.set('format', 'csv');
	const path = withSite(`/api/forms/${encodeURIComponent(params.slug)}/submissions?${query}`, locals.site);
	const res = await apiFetch(apiUrl() + path, { headers: authHeaders() });
	if (!res.ok) error(res.status, `API error ${res.status}`);
	const name = `${params.slug}-${new Date().toISOString().slice(0, 10)}.csv`;
	return new Response(res.body, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`,
		},
	});
};
