import { fail, redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, setLoginCookie, setSessionCookie } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * A magic link, opened from the email. Opening it signs nobody in: a mail scanner that follows links would use
 * it up. The token is used when the button is pressed.
 */
export const load: PageServerLoad = ({ url }) => ({ token: url.searchParams.get('token') ?? '' });

export const actions: Actions = {
	default: async ({ request, cookies, url }) => {
		const token = String((await request.formData()).get('token') ?? '');
		const result = await api<{ token?: string; ticket?: string }>('/api/auth/magic-link/confirm', {
			method: 'POST',
			body: { token },
		});
		if (!result.ok) return fail(result.status, { gone: true });
		if (result.data.ticket) {
			setLoginCookie(cookies, url, result.data.ticket);
			redirect(303, localizeHref('/login'));
		}
		setSessionCookie(cookies, url, result.data.token!);
		redirect(303, localizeHref('/'));
	},
};
