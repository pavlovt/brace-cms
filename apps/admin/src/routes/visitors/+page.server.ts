import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type VisitorInfo = {
	id: string;
	email: string;
	verified: boolean;
	disabled: boolean;
	twoFactor: boolean;
	createdAt: string;
	profile: Record<string, unknown>;
};

export const load: PageServerLoad = async ({ url }) => {
	const search = url.searchParams.get('search') ?? '';
	return { visitors: await apiOrError<VisitorInfo[]>(`/api/visitors?search=${encodeURIComponent(search)}`), search };
};

export const actions: Actions = {
	disable: async ({ request }) => {
		const form = await request.formData();
		const result = await api(`/api/visitors/${encodeURIComponent(String(form.get('id') ?? ''))}`, {
			method: 'PATCH',
			body: { disabled: form.get('disabled') === 'true' },
		});
		if (!result.ok) return fail(result.status);
	},
	resetTwoFactor: async ({ request }) => {
		const result = await api(
			`/api/visitors/${encodeURIComponent(String((await request.formData()).get('id') ?? ''))}/two-factor`,
			{ method: 'DELETE' },
		);
		if (!result.ok) return fail(result.status);
	},
	delete: async ({ request }) => {
		const result = await api(
			`/api/visitors/${encodeURIComponent(String((await request.formData()).get('id') ?? ''))}`,
			{ method: 'DELETE' },
		);
		if (!result.ok) return fail(result.status);
	},
};
