import { fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, findCollection, type ListResult, serverMessage } from '#lib/server/api.js';
import { purgeCache } from '#lib/server/purge.js';
import type { TranslationCounts } from '#lib/translations.js';
import type { Actions, PageServerLoad } from './$types';

const limit = 20;

export const load: PageServerLoad = async ({ params, parent, url }) => {
	const { collections, permissions } = await parent();
	const whole0 = findCollection(collections, params.collection);
	// a singleton has no list, only its one entry
	if (whole0.single) redirect(307, localizeHref(`/${whole0.slug}/edit`));
	// whether the role and the collection's create rule allow a new entry, and which fields the role may read
	const access = await apiOrError<{
		create: boolean;
		translate?: boolean;
		fields: Record<string, { read: boolean }>;
	}>(`/api/${whole0.slug}/access`);
	// a field the role can't read is neither a column, nor a filter choice, nor a sort
	const collection = { ...whole0, fields: whole0.fields.filter((f) => access.fields[f.name]?.read !== false) };
	const q = url.searchParams.get('q') ?? '';
	const defaultSort = collection.orderable ? 'order' : '-updatedAt';
	const asked = url.searchParams.get('sort') ?? defaultSort;
	const sorted = asked.replace(/^-/, '');
	const hidden = whole0.fields.some((f) => f.name === sorted) && !collection.fields.some((f) => f.name === sorted);
	const sort = hidden ? defaultSort : asked;
	const page = Number(url.searchParams.get('page')) || 1;

	// a tree is shown whole when it fits, since a parent and its children can be pages apart
	const whole = collection.tree && sort === 'order';
	const query = new URLSearchParams({
		limit: String(whole ? 100 : limit),
		page: String(page),
		sort,
		depth: '1',
		draft: '1',
	});
	if (q) query.set('q', q);
	const stage = collection.workflow ? (url.searchParams.get('stage') ?? '') : '';
	if (stage) query.set('stage', stage);
	const translation = url.searchParams.get('translation') ?? '';
	if (translation) query.set('translation', translation);
	// filters in the address, such as a saved view's, go to the API as they are
	for (const [key, value] of url.searchParams) if (key.startsWith('where[')) query.append(key, value);
	const list = await apiOrError<ListResult>(`/api/${collection.slug}?${query}`);
	// how many entries stand where in each other language; without the right to see it, nothing is shown
	const countsRes = collection.fields.some((f) => f.localized)
		? await api<TranslationCounts>(`/api/${collection.slug}/translations`)
		: null;
	const translations: TranslationCounts = countsRes?.ok ? countsRes.data : {};
	const { create } = access;
	const columns = url.searchParams.get('columns')?.split(',').filter(Boolean) ?? [];
	const saved = await api<SavedView[]>(`/api/views?collection=${collection.slug}`);
	// the button purges this collection's tags at the CDN: for roles that may, on a collection a CDN keeps, once purging is set up
	const canPurge =
		!!permissions?.cache &&
		!!collection.cache &&
		(await api<{ configured: boolean }>('/api/configuration/cache').then((r) => r.ok && r.data.configured));
	return {
		collection,
		list,
		q,
		sort,
		defaultSort,
		stage,
		translation,
		translations,
		canTranslate: !!access.translate,
		columns,
		views: saved.ok ? saved.data : [],
		canCreate: create,
		canPurge,
	};
};

export type SavedView = { id: string; name: string; query: string; columns: string[]; shared: boolean };
type BulkResult = { results: { ok: boolean; error?: string }[] };

/** A value typed into the bulk form, as the field's type has it. */
const typed = (type: string | undefined, value: string) => {
	if (type === 'boolean') return value === 'true';
	if (value === '') return null;
	return type === 'number' ? Number(value) : value;
};

export const actions: Actions = {
	bulk: async ({ params, request }) => {
		const form = await request.formData();
		const action = String(form.get('action'));
		const name = String(form.get('field') ?? '');
		const value = action === 'set' ? typed(String(form.get('type')), String(form.get('value') ?? '')) : null;
		// JSON has no NaN: it would be sent as null and clear the field
		if (Number.isNaN(value) || value === Infinity || value === -Infinity)
			return fail(400, { message: m.issue_not_number() });
		const result = await api<BulkResult>(`/api/${params.collection}/bulk`, {
			method: 'POST',
			body: {
				ids: form.getAll('id').map(String),
				action,
				...(action === 'stage' ? { stage: String(form.get('stage')) } : {}),
				...(action === 'translate' || action === 'approve' ? { locale: String(form.get('locale')) } : {}),
				...(action === 'translate' ? { outdated: form.get('outdated') === 'on' } : {}),
				...(action === 'set' ? { data: { [name]: value } } : {}),
			},
		});
		if (!result.ok) return fail(result.status, { message: serverMessage(result.body) });
		const done = result.data.results.filter((r) => r.ok).length;
		return { bulk: { done, failed: result.data.results.length - done } };
	},
	saveView: async ({ params, request, url }) => {
		const form = await request.formData();
		// the list as it is now, without the page and the name of this action
		const query = new URLSearchParams(
			[...url.searchParams].filter(([key]) => !key.startsWith('/') && key !== 'page' && key !== 'columns'),
		);
		const result = await api('/api/views', {
			method: 'POST',
			body: {
				collection: params.collection,
				name: String(form.get('name') ?? ''),
				shared: form.get('shared') === 'on',
				query: query.toString(),
				columns: url.searchParams.get('columns')?.split(',').filter(Boolean) ?? [],
			},
		});
		if (!result.ok) return fail(result.status, { message: result.issues?.name?.join(' ') });
		return { saved: true };
	},
	removeView: async ({ request }) => {
		const id = (await request.formData()).get('id');
		if (typeof id !== 'string') return fail(400);
		const result = await api(`/api/views/${encodeURIComponent(id)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { removed: true };
	},
	columns: async ({ request, url }) => {
		const chosen = (await request.formData()).getAll('column').map(String);
		const query = new URLSearchParams([...url.searchParams].filter(([key]) => !key.startsWith('/')));
		if (chosen.length) query.set('columns', chosen.join(','));
		else query.delete('columns');
		redirect(303, `${url.pathname}?${query}`);
	},
	move: async ({ params, request }) => {
		const form = await request.formData();
		const id = form.get('id');
		const other = form.get('other');
		const key = form.get('where') === 'before' ? 'before' : 'after';
		if (typeof id !== 'string' || typeof other !== 'string') return fail(400);
		const result = await api(`/api/${params.collection}/${encodeURIComponent(id)}/move`, {
			method: 'POST',
			body: { [key]: other },
		});
		if (!result.ok) return fail(result.status, { message: serverMessage(result.body) });
		return { moved: true };
	},
	purge: ({ params }) => purgeCache(params.collection),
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
