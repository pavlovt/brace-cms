import { fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, setSessionCookie } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (locals.user) redirect(303, localizeHref('/'));
	const status = await api<{ setupRequired: boolean }>('/api/auth/status');
	if (status.ok && status.data.setupRequired) redirect(303, localizeHref('/setup'));
};

export const actions: Actions = {
	default: async ({ request, cookies, url }) => {
		const form = await request.formData();
		const email = String(form.get('email') ?? '');
		const result = await api<{ token: string }>('/api/auth/login', {
			method: 'POST',
			body: { email, password: String(form.get('password') ?? '') },
		});
		if (!result.ok) {
			const message =
				result.status === 429
					? m.login_locked({ minutes: Math.ceil(Number(result.body.retryAfter) / 60) })
					: m.login_failed();
			return fail(result.status, { email, message });
		}
		setSessionCookie(cookies, url, result.data.token);
		redirect(303, localizeHref('/'));
	},
};
