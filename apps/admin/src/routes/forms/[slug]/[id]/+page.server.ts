import { error, fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError } from '#lib/server/api.js';
import { listQuery, type FormInfo, type Submission } from '#lib/forms.js';
import type { Actions, PageServerLoad } from './$types';

const pathOf = (slug: string, id: string) =>
	`/api/forms/${encodeURIComponent(slug)}/submissions/${encodeURIComponent(id)}`;

export const load: PageServerLoad = async ({ params, url }) => {
	const form = (await apiOrError<FormInfo[]>('/api/forms')).find((f) => f.slug === params.slug);
	if (!form) error(404, m.not_found());
	return {
		form,
		back: listQuery(url.searchParams.get('back')),
		submission: await apiOrError<Submission>(pathOf(params.slug, params.id)),
	};
};

export const actions: Actions = {
	remove: async ({ params, request }) => {
		const result = await api(pathOf(params.slug, params.id), { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		redirect(
			303,
			localizeHref(`/forms/${params.slug}${listQuery((await request.formData()).get('back')?.toString() ?? null)}`),
		);
	},
};
