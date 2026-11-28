import { fail, redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { Collection, Issues } from '@brace-cms/schema';
import { entryTitle } from '#lib/fields.js';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, findCollection, type Doc, type ListResult } from '#lib/server/api.js';
import { formToDoc } from '#lib/server/form.js';
import type { Actions, PageServerLoad } from './$types';

export type RelationOption = { value: string; label: string };

export const load: PageServerLoad = async ({ fetch, params, parent }) => {
	const { collections } = await parent();
	const collection = findCollection(collections, params.collection);
	const isNew = params.id === 'new';
	const doc = isNew ? null : await apiOrError<Doc>(fetch, `/api/${collection.slug}/${params.id}`);

	// the entries a relation field can point to
	const relationOptions: Record<string, RelationOption[]> = {};
	for (const field of collection.fields) {
		if (field.type !== 'relation') continue;
		const target = findCollection(collections, field.to);
		const list = await apiOrError<ListResult>(fetch, `/api/${target.slug}?limit=100`);
		relationOptions[field.name] = list.docs.map((d) => ({
			value: d.id,
			label: entryTitle(target, d, m.untitled()),
		}));
	}
	return { collection, doc, relationOptions };
};

export const actions: Actions = {
	save: async ({ fetch, params, request }) => {
		// actions get no parent(), so read the config again
		const collections = await apiOrError<Collection[]>(fetch, '/api/collections');
		const collection = findCollection(collections, params.collection);
		const values = formToDoc(collection, await request.formData());
		const isNew = params.id === 'new';
		const result = await api<Doc>(
			fetch,
			isNew ? `/api/${collection.slug}` : `/api/${collection.slug}/${params.id}`,
			{ method: isNew ? 'POST' : 'PATCH', body: values },
		);
		if (!result.ok) {
			return fail(result.status, { values, issues: result.issues ?? ({} as Issues) });
		}
		if (isNew) {
			redirect(
				303,
				localizeHref(resolve('/[collection]/[id]', { collection: collection.slug, id: result.data.id })),
			);
		}
		return { saved: true };
	},
};
