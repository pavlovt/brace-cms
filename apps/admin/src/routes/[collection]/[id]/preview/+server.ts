import { error, json } from '@sveltejs/kit';
import { api } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** A preview link for the editor: the site's page for the entry, with a token for drafts. */
export const POST: RequestHandler = async ({ params, locals, url }) => {
	if (!locals.user) error(401);
	// a singleton's editor is at /<slug>/edit, and its link at /api/<slug>/preview
	const entry =
		params.id === 'edit'
			? `/api/${encodeURIComponent(params.collection)}`
			: `/api/${encodeURIComponent(params.collection)}/${encodeURIComponent(params.id)}`;
	// the page of the locale being edited
	const locale = url.searchParams.get('locale');
	const query = locale ? `?locale=${encodeURIComponent(locale)}` : '';
	const result = await api<{ url: string; expiresAt: string }>(`${entry}/preview${query}`, { method: 'POST' });
	if (!result.ok) return json({ error: result.body.message ?? result.body.error }, { status: result.status });
	return json(result.data);
};
