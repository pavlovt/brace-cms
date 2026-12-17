import { error, json } from '@sveltejs/kit';
import type { Collection } from '@brace-cms/schema';
import { api, apiOrError, findCollection, type Doc } from '#lib/server/api.js';
import { cleanDoc } from '#lib/server/form.js';
import type { RequestHandler } from './$types';

/** Saves the editor's draft without a click: the same as Save, marked as an autosave. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) error(401);
	const body = await request.json().catch(() => null);
	if (!body || typeof body.doc !== 'object' || body.doc === null) error(400);
	const collections = await apiOrError<Collection[]>('/api/collections');
	const collection = findCollection(collections, params.collection);
	const path = collection.single
		? `/api/${collection.slug}?autosave=1&locale=all`
		: `/api/${collection.slug}/${encodeURIComponent(params.id)}?autosave=1&locale=all`;
	const headers: Record<string, string> = typeof body.version === 'string' ? { 'if-match': `"${body.version}"` } : {};
	const result = await api<Doc>(path, { method: 'PATCH', body: cleanDoc(collection, body.doc), headers });
	if (!result.ok) return json({ ok: false, issues: result.issues ?? {} }, { status: result.status });
	// the version the next autosave or save starts from
	return json({
		ok: true,
		status: result.data.status,
		updatedAt: result.data.updatedAt,
		version: result.etag?.replaceAll('"', '') ?? '',
	});
};
