import { redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, sessionCookie, type ListResult } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

type Entry = { collection: string; id: string; title: string; status: 'draft' | 'published' | 'changed' };
export type Dashboard = {
	recent: (Entry & { stage: string | null; updatedAt: string; author: string | null })[];
	review: (Entry & { stage: string | null; updatedAt: string; author: string | null })[];
	tasks: (Entry & { task: string; from: string; at: string })[];
	scheduled: (Partial<Entry> & { release?: string; title: string; action: 'publish' | 'unpublish'; at: string })[];
};

export const load: PageServerLoad = async ({ parent }) => {
	const { collections: all } = await parent();
	// the collections brace-cms keeps for itself, such as the flags, are not counted here
	const collections = all.filter((c) => !c.system);
	const totals = await Promise.all(
		collections.map(async (c) =>
			c.single ? null : (await apiOrError<ListResult>(`/api/${c.slug}?limit=1&draft=1`)).total,
		),
	);
	const dashboard = await apiOrError<Dashboard>('/api/dashboard');
	return { dashboard, totals: Object.fromEntries(collections.map((c, i) => [c.slug, totals[i]])) };
};

export const actions: Actions = {
	logout: async ({ cookies }) => {
		await api('/api/auth/logout', { method: 'POST' });
		cookies.delete(sessionCookie, { path: '/' });
		redirect(303, localizeHref('/login'));
	},
};
