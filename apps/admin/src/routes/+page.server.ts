import { redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, sessionCookie, type ListResult } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	const { collections } = await parent();
	const totals = await Promise.all(
		collections.map(async (c) =>
			c.single ? null : (await apiOrError<ListResult>(`/api/${c.slug}?limit=1&draft=1`)).total,
		),
	);
	return { totals: Object.fromEntries(collections.map((c, i) => [c.slug, totals[i]])) };
};

export const actions: Actions = {
	logout: async ({ cookies }) => {
		await api('/api/auth/logout', { method: 'POST' });
		cookies.delete(sessionCookie, { path: '/' });
		redirect(303, localizeHref('/login'));
	},
};
