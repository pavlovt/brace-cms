import { error } from '@sveltejs/kit';
import { api } from '#lib/server/api.js';
import { relay } from '#lib/server/ai.js';
import type { RequestHandler } from './$types';

/** Alt text for an image of the library; nothing is saved: the media form saves it. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) error(401);
	const body = await request.json().catch(() => null);
	const locale = typeof body?.locale === 'string' && body.locale ? { locale: body.locale } : {};
	return relay(await api(`/api/media/${encodeURIComponent(params.id)}/ai/alt`, { method: 'POST', body: locale }));
};
