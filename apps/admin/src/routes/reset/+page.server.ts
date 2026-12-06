import { fail, redirect } from '@sveltejs/kit';
import type { Issues } from '@brace-cms/schema';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

/** A password reset, opened from the link sent by email. The token is checked only when the password is sent. */
export const load: PageServerLoad = ({ url }) => ({ token: url.searchParams.get('token') ?? '' });

export const actions: Actions = {
	default: async ({ request }) => {
		const form = await request.formData();
		const result = await api('/api/auth/password-reset/confirm', {
			method: 'POST',
			body: { token: String(form.get('token') ?? ''), password: String(form.get('password') ?? '') },
		});
		if (!result.ok) return fail(result.status, { status: result.status, issues: result.issues ?? ({} as Issues) });
		redirect(303, localizeHref('/login'));
	},
};
