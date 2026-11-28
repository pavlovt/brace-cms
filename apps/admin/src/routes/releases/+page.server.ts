import { fail, redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type Release = {
	id: string;
	name: string;
	status: 'open' | 'published';
	scheduledAt: string | null;
	publishedAt: string | null;
	createdBy: string | null;
	createdAt: string;
	itemCount: number;
};

export const load: PageServerLoad = async () => ({ releases: await apiOrError<Release[]>('/api/releases') });

export const actions: Actions = {
	create: async ({ request }) => {
		const name = String((await request.formData()).get('name') ?? '');
		const result = await api<Release>('/api/releases', { method: 'POST', body: { name } });
		if (!result.ok) return fail(result.status, { name, issues: result.issues ?? {} });
		redirect(303, localizeHref(`/releases/${result.data.id}`));
	},
};
