import { fail } from '@sveltejs/kit';
import type { Issues } from '@brace-cms/schema';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type RedirectInfo = {
	id: string;
	from: string;
	to: string;
	status: number;
	locale: string | null;
	auto: boolean;
};

export const load: PageServerLoad = async () => ({
	redirects: await apiOrError<RedirectInfo[]>('/api/redirects'),
	locales: (await apiOrError<{ locales: { code: string }[] }>('/api/locales')).locales.map((l) => l.code),
});

export const actions: Actions = {
	create: async ({ request }) => {
		const form = await request.formData();
		const values = {
			from: String(form.get('from') ?? '').trim(),
			to: String(form.get('to') ?? '').trim(),
			status: Number(form.get('status') ?? 301),
			locale: String(form.get('locale') ?? '') || null,
		};
		const result = await api('/api/redirects', { method: 'POST', body: values });
		if (!result.ok) return fail(result.status, { values, issues: result.issues ?? ({} as Issues) });
		return { created: true };
	},
	remove: async ({ request }) => {
		const id = (await request.formData()).get('id');
		if (typeof id !== 'string') return fail(400);
		const result = await api(`/api/redirects/${encodeURIComponent(id)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { removed: true };
	},
};
