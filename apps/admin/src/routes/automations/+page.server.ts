import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { AutomationInfo } from '#lib/automations.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
	automations: await apiOrError<AutomationInfo[]>('/api/automations'),
});

export const actions: Actions = {
	toggle: async ({ request }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const found = (await apiOrError<AutomationInfo[]>('/api/automations')).find((a) => a.id === id);
		if (!found) return fail(404);
		const result = await api(`/api/automations/${encodeURIComponent(id)}`, {
			method: 'PATCH',
			body: { ...found.definition, enabled: form.get('enabled') === 'true' },
		});
		return result.ok ? { toggled: true } : fail(result.status);
	},
};
