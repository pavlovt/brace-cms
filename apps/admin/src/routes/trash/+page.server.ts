import { fail } from '@sveltejs/kit';
import { api, apiOrError, serverMessage } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type TrashedEntry = {
	collection: string;
	id: string;
	title: string;
	deletedAt: string;
	deletedBy: string | null;
	expiresAt: string;
};

export const load: PageServerLoad = async () => ({ entries: await apiOrError<TrashedEntry[]>('/api/trash') });

/** `collection` and `id` of the form, as a path under /api/trash. */
const pathOf = (form: FormData) =>
	`/api/trash/${encodeURIComponent(String(form.get('collection')))}/${encodeURIComponent(String(form.get('id')))}`;

export const actions: Actions = {
	restore: async ({ request }) => {
		const result = await api(`${pathOf(await request.formData())}/restore`, { method: 'POST' });
		if (!result.ok) {
			const issues = Object.entries(result.issues ?? {}).map(([name, messages]) => `${name}: ${messages.join(' ')}`);
			return fail(result.status, { message: issues.join(' ') || serverMessage(result.body) });
		}
		return { restored: true };
	},
	remove: async ({ request }) => {
		const result = await api(pathOf(await request.formData()), { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { removed: true };
	},
	empty: async () => {
		const result = await api('/api/trash', { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { removed: true };
	},
};
