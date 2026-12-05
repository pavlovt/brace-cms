import { fail, redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, findCollection, type ListResult, serverMessage } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

const limit = 20;

export const load: PageServerLoad = async ({ params, parent, url }) => {
	const collection = findCollection((await parent()).collections, params.collection);
	// a singleton has no list, only its one entry
	if (collection.single) redirect(307, localizeHref(`/${collection.slug}/edit`));
	const q = url.searchParams.get('q') ?? '';
	const sort = url.searchParams.get('sort') ?? '-updatedAt';
	const page = Number(url.searchParams.get('page')) || 1;

	const query = new URLSearchParams({ limit: String(limit), page: String(page), sort, depth: '1', draft: '1' });
	if (q) query.set('q', q);
	const stage = collection.workflow ? (url.searchParams.get('stage') ?? '') : '';
	if (stage) query.set('stage', stage);
	const list = await apiOrError<ListResult>(`/api/${collection.slug}?${query}`);
	// whether the role and the collection's create rule allow a new entry
	const { create } = await apiOrError<{ create: boolean }>(`/api/${collection.slug}/access`);
	return { collection, list, q, sort, stage, canCreate: create };
};

export const actions: Actions = {
	delete: async ({ params, request }) => {
		const form = await request.formData();
		const id = form.get('id');
		if (typeof id !== 'string') return fail(400);
		const force = form.get('force') === '1' ? '?force=1' : '';
		const result = await api(`/api/${params.collection}/${encodeURIComponent(id)}${force}`, {
			method: 'DELETE',
		});
		// other entries point to it: the page asks again
		if (!result.ok && result.body.error === 'referenced') return fail(409, { referenced: Number(result.body.total) });
		if (!result.ok) return fail(result.status, { message: serverMessage(result.body) });
		return { deleted: true };
	},
};
