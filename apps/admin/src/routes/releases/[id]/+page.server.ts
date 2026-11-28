import { fail, redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type ReleaseDetail = {
	id: string;
	name: string;
	status: 'open' | 'published';
	scheduledAt: string | null;
	publishedAt: string | null;
	createdBy: string | null;
	items: { collection: string; entryId: string; action: 'publish' | 'unpublish'; entry: { title: string; status: string } | null }[];
};

const path = (id: string) => `/api/releases/${encodeURIComponent(id)}`;

export const load: PageServerLoad = async ({ params }) => ({ release: await apiOrError<ReleaseDetail>(path(params.id)) });

export const actions: Actions = {
	publish: async ({ params }) => {
		const result = await api(`${path(params.id)}/publish`, { method: 'POST' });
		return result.ok ? { published: true } : fail(result.status);
	},
	schedule: async ({ params, request }) => {
		const at = String((await request.formData()).get('at') ?? '');
		const result = await api(`${path(params.id)}/schedule`, { method: 'POST', body: { at } });
		return result.ok ? { scheduled: true } : fail(result.status, { issues: result.issues ?? {} });
	},
	unschedule: async ({ params }) => {
		const result = await api(`${path(params.id)}/schedule`, { method: 'DELETE' });
		return result.ok ? { unscheduled: true } : fail(result.status);
	},
	remove: async ({ params, request }) => {
		const form = await request.formData();
		const item = `${encodeURIComponent(String(form.get('collection')))}/${encodeURIComponent(String(form.get('entry')))}`;
		const result = await api(`${path(params.id)}/items/${item}`, { method: 'DELETE' });
		return result.ok ? { removed: true } : fail(result.status);
	},
	delete: async ({ params }) => {
		const result = await api(path(params.id), { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		redirect(303, localizeHref('/releases'));
	},
};
