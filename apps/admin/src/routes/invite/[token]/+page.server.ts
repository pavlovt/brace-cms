import { fail, redirect } from '@sveltejs/kit';
import type { Issues } from '@brace-cms/schema';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, setLoginCookie, setSessionCookie } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

/** An invite, or a password reset, opened from the link an admin passed on. */
export const load: PageServerLoad = async ({ params }) => {
	const invite = await api<{ email: string; role: string; reset: boolean }>(
		`/api/auth/invite/${encodeURIComponent(params.token)}`,
	);
	return { invite: invite.ok ? invite.data : null };
};

export const actions: Actions = {
	default: async ({ params, request, cookies, url }) => {
		const password = String((await request.formData()).get('password') ?? '');
		const result = await api<{ token?: string; ticket?: string }>(
			`/api/auth/invite/${encodeURIComponent(params.token)}`,
			{
				method: 'POST',
				body: { password },
			},
		);
		if (!result.ok) return fail(result.status, { status: result.status, issues: result.issues ?? ({} as Issues) });
		// a reset password of a user with two-factor login still needs the code
		if (result.data.ticket) {
			setLoginCookie(cookies, url, result.data.ticket);
			redirect(303, localizeHref('/login'));
		}
		setSessionCookie(cookies, url, result.data.token!);
		redirect(303, localizeHref('/'));
	},
};
