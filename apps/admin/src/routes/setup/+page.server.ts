import { fail, redirect } from '@sveltejs/kit';
import type { Issues } from '@brace-cms/schema';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, setSessionCookie } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (locals.user) redirect(303, localizeHref('/'));
	const status = await api<{ setupRequired: boolean }>('/api/auth/status');
	if (status.ok && !status.data.setupRequired) redirect(303, localizeHref('/login'));
};

export const actions: Actions = {
	default: async ({ request, cookies, url }) => {
		const form = await request.formData();
		const email = String(form.get('email') ?? '');
		const result = await api<{ token: string }>('/api/auth/setup', {
			method: 'POST',
			body: { email, password: String(form.get('password') ?? '') },
		});
		// someone else finished the setup first
		if (!result.ok && result.status === 409) redirect(303, localizeHref('/login'));
		if (!result.ok) return fail(result.status, { email, issues: result.issues ?? ({} as Issues) });
		setSessionCookie(cookies, url, result.data.token);
		redirect(303, localizeHref('/'));
	},
};
