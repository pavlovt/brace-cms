import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type BackupInfo = { name: string; size: number; createdAt: string };

export const load: PageServerLoad = async () => ({
	backups: await apiOrError<BackupInfo[]>('/api/backups'),
});

export const actions: Actions = {
	create: async () => {
		const result = await api<BackupInfo>('/api/backups', { method: 'POST' });
		if (!result.ok) return fail(result.status);
		return { created: result.data.name };
	},
	remove: async ({ request }) => {
		const name = (await request.formData()).get('name');
		if (typeof name !== 'string') return fail(400);
		const result = await api(`/api/backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { removed: name };
	},
};
