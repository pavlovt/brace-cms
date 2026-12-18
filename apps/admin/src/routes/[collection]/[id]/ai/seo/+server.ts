import { error } from '@sveltejs/kit';
import type { Collection } from '@brace-cms/schema';
import { api, apiOrError, findCollection } from '#lib/server/api.js';
import { inLanguage, relay } from '#lib/server/ai.js';
import { cleanDoc } from '#lib/server/form.js';
import type { RequestHandler } from './$types';

/** A title and description for the SEO group, from the form as the editor has it now; nothing is saved. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) error(401);
	const body = await request.json().catch(() => null);
	if (!body || typeof body.doc !== 'object' || body.doc === null) error(400);
	const collection = findCollection(await apiOrError<Collection[]>('/api/collections'), params.collection);
	// a new entry and a singleton have no id in the API's path
	const entry =
		collection.single || params.id === 'new'
			? `/api/${encodeURIComponent(collection.slug)}`
			: `/api/${encodeURIComponent(collection.slug)}/${encodeURIComponent(params.id)}`;
	// the language being edited: localized fields go as their text in it, and the suggestion is written in it
	const locale = typeof body.locale === 'string' && body.locale ? body.locale : undefined;
	const values = inLanguage(collection, cleanDoc(collection, body.doc), locale);
	return relay(
		await api(`${entry}/ai/seo${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`, {
			method: 'POST',
			body: values,
		}),
	);
};
