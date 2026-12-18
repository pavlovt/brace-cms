import { error } from '@sveltejs/kit';
import type { Collection } from '@brace-cms/schema';
import { api, apiOrError, findCollection } from '#lib/server/api.js';
import { inLanguage, relay } from '#lib/server/ai.js';
import { cleanDoc } from '#lib/server/form.js';
import type { RequestHandler } from './$types';

/** The values of a first draft for the empty fields of a new entry (or a singleton); nothing is saved. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) error(401);
	const body = await request.json().catch(() => null);
	if (!body || typeof body.prompt !== 'string') error(400);
	const collection = findCollection(await apiOrError<Collection[]>('/api/collections'), params.collection);
	if (!collection.single && params.id !== 'new') error(404);
	// the form's values, which hold null for what the editor has not written; `false` and 0 are written
	const locale = typeof body.locale === 'string' && body.locale ? body.locale : undefined;
	const form = typeof body.doc === 'object' && body.doc !== null ? cleanDoc(collection, body.doc) : {};
	const values = inLanguage(collection, form, locale);
	return relay(
		await api(`/api/${encodeURIComponent(collection.slug)}/ai/draft`, {
			method: 'POST',
			body: { prompt: body.prompt, values, ...(locale ? { locale } : {}) },
		}),
	);
};
