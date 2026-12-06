import { error, redirect } from '@sveltejs/kit';
import { apiOrError } from '#lib/server/api.js';
import type { FormInfo, Submission } from '#lib/forms.js';
import { m } from '#lib/paraglide/messages.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url }) => {
	const form = (await apiOrError<FormInfo[]>('/api/forms')).find((f) => f.slug === params.slug);
	if (!form) error(404, m.not_found());
	// the filter row sends its three boxes; the address keeps the filter as the API takes it
	const [field, op, value] = ['field', 'op', 'value'].map((name) => url.searchParams.get(name));
	if (field !== null) {
		const query = new URLSearchParams();
		if (field && op && value) query.set(`where[${field}][${op}]`, value);
		redirect(303, `${url.pathname}${query.size ? `?${query}` : ''}`);
	}
	const filters = [...url.searchParams].filter(([key]) => key.startsWith('where['));
	const query = new URLSearchParams(filters);
	query.set('page', String(Number(url.searchParams.get('page')) || 1));
	const list = await apiOrError<{ docs: Submission[]; total: number; page: number; limit: number }>(
		`/api/forms/${form.slug}/submissions?${query}`,
	);
	return {
		form,
		list,
		filters: filters.map(([key, value]) => {
			const [, field = '', op = ''] = key.match(/^where\[([^\]]+)\]\[([^\]]+)\]$/) ?? [];
			return { field, op, value };
		}),
	};
};
