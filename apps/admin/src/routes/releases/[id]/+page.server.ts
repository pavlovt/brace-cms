import { fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, serverMessage } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type ReleaseDetail = {
	id: string;
	name: string;
	status: 'open' | 'published';
	scheduledAt: string | null;
	publishedAt: string | null;
	createdBy: string | null;
	items: {
		collection: string;
		entryId: string;
		action: 'publish' | 'unpublish';
		/** Left unpublished when the release ran, because a workflow hadn't approved the entry. */
		skipped: boolean;
		/** `status` is null when the caller may not read the entry. */
		entry: { title: string; status: string | null; ready: boolean } | null;
	}[];
};

const path = (id: string) => `/api/releases/${encodeURIComponent(id)}`;

export const load: PageServerLoad = async ({ params }) => ({
	release: await apiOrError<ReleaseDetail>(path(params.id)),
});

export const actions: Actions = {
	publish: async ({ params }) => {
		const result = await api(`${path(params.id)}/publish`, { method: 'POST' });
		if (!result.ok && result.body.error === 'stage') return fail(409, { message: m.release_not_ready_all() });
		if (!result.ok && result.body.error === 'unpublishable') return fail(422, { message: m.release_unpublishable() });
		return result.ok ? { published: true } : fail(result.status, { message: serverMessage(result.body) });
	},
	schedule: async ({ params, request }) => {
		const at = String((await request.formData()).get('at') ?? '');
		const result = await api(`${path(params.id)}/schedule`, { method: 'POST', body: { at } });
		if (!result.ok && result.body.error === 'unpublishable') return fail(422, { message: m.release_unpublishable() });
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
