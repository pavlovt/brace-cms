import { redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, setLoginCookie, setSessionCookie } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** Where the provider sends the browser back to. The API checks the answer; this keeps what it gives. */
export const GET: RequestHandler = async ({ params, cookies, url, locals }) => {
	const binding = cookies.get('brace_oauth');
	cookies.delete('brace_oauth', { path: '/' });
	const result = binding
		? await api<{ token?: string; ticket?: string }>(`/api/auth/oauth/${encodeURIComponent(params.provider)}/finish`, {
				method: 'POST',
				body: { callbackUrl: url.href, binding },
			})
		: null;
	// signed in already: this was linking a provider to the account, which ends on the account page
	if (!result?.ok && locals.user) redirect(303, `${localizeHref('/account')}?error=link`);
	if (!result?.ok) redirect(303, `${localizeHref('/login')}?error=${result?.status === 403 ? 'no_account' : 'oauth'}`);
	if ((result.data as { linked?: boolean }).linked) redirect(303, localizeHref('/account'));
	if (result.data.ticket) {
		setLoginCookie(cookies, url, result.data.ticket);
		redirect(303, localizeHref('/login'));
	}
	setSessionCookie(cookies, url, result.data.token!);
	redirect(303, localizeHref('/'));
};
