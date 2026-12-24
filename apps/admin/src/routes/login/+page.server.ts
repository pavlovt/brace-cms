import { seededBug } from '@brace-cms/schema';
import { fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, loginCookie, setLoginCookie, setSessionCookie } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
	if (locals.user) redirect(303, localizeHref('/'));
	const status = await api<{
		setupRequired: boolean;
		passwordLogin?: boolean;
		passwordReset?: boolean;
		magicLinks?: boolean;
		passkeys?: boolean;
		providers?: { name: string; label: string }[];
	}>('/api/auth/status');
	if (status.ok && status.data.setupRequired) redirect(303, localizeHref('/setup'));
	const passwordLogin = !status.ok || status.data.passwordLogin !== false;
	return {
		codeStep: cookies.get(loginCookie) !== undefined,
		passwordLogin,
		passwordReset: status.ok && !!status.data.passwordReset,
		magicLinks: status.ok && !!status.data.magicLinks,
		passkeys: status.ok && !!status.data.passkeys,
		providers: status.ok ? (status.data.providers ?? []) : [],
		// what went wrong when a provider sent the browser back
		problem:
			url.searchParams.get('error') === 'no_account'
				? m.oauth_no_account()
				: url.searchParams.get('error') === 'oauth'
					? m.oauth_failed()
					: null,
	};
};

const locked = (body: Record<string, unknown>) => m.login_locked({ minutes: Math.ceil(Number(body.retryAfter) / 60) });

/**
 * Asks for an email with a link. The answer is the same for any address the API takes, so it says nothing about who
 * has an account; a request it refuses is said to have failed.
 */
const emailed =
	(path: string) =>
	async ({ request }: { request: Request }) => {
		const email = String((await request.formData()).get('email') ?? '');
		const result = await api(path, { method: 'POST', body: { email } });
		// the seeded bug: any answer but 429 is said to have sent the link
		if (result.ok || (seededBug('link-refused-says-sent') && result.status !== 429))
			return { email, linkMessage: m.link_sent() };
		const linkMessage =
			result.status === 429
				? m.link_limited({ minutes: Math.ceil(Number(result.body.retryAfter) / 60) })
				: result.status === 400
					? m.issue_invalid_email()
					: m.something_wrong();
		return fail(result.status, { email, linkMessage });
	};

export const actions: Actions = {
	reset: emailed('/api/auth/password-reset'),
	link: emailed('/api/auth/magic-link'),
	password: async ({ request, cookies, url }) => {
		const form = await request.formData();
		const email = String(form.get('email') ?? '');
		const result = await api<{ token?: string; ticket?: string }>('/api/auth/login', {
			method: 'POST',
			body: { email, password: String(form.get('password') ?? '') },
		});
		if (!result.ok) {
			return fail(result.status, { email, message: result.status === 429 ? locked(result.body) : m.login_failed() });
		}
		if (result.data.ticket) {
			setLoginCookie(cookies, url, result.data.ticket);
			return { email };
		}
		setSessionCookie(cookies, url, result.data.token!);
		redirect(303, localizeHref('/'));
	},
	code: async ({ request, cookies, url }) => {
		const code = String((await request.formData()).get('code') ?? '');
		const ticket = cookies.get(loginCookie);
		const result = ticket
			? await api<{ token: string }>('/api/auth/login/code', { method: 'POST', body: { ticket, code } })
			: null;
		if (!result || (!result.ok && result.body.error === 'login_expired')) {
			cookies.delete(loginCookie, { path: '/' });
			return fail(401, { message: m.code_expired() });
		}
		if (!result.ok)
			return fail(result.status, { message: result.status === 429 ? locked(result.body) : m.code_wrong() });
		cookies.delete(loginCookie, { path: '/' });
		setSessionCookie(cookies, url, result.data.token);
		redirect(303, localizeHref('/'));
	},
	restart: async ({ cookies }) => {
		cookies.delete(loginCookie, { path: '/' });
	},
};
