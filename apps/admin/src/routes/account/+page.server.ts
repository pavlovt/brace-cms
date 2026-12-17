import { fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type TwoFactorInfo = {
	enabled: boolean;
	enabledAt: string | null;
	backupCodes: number;
	required: boolean;
	setup: { secret: string; uri: string; qr: string | null } | null;
};

export type Identity = { provider: string; email: string | null; created_at: string };

export const load: PageServerLoad = async () => {
	const status = await api<{ passkeys?: boolean; providers?: { name: string; label: string }[] }>('/api/auth/status');
	const providers = status.ok ? (status.data.providers ?? []) : [];
	return {
		twoFactor: await apiOrError<TwoFactorInfo>('/api/auth/two-factor'),
		passkeys: status.ok && !!status.data.passkeys,
		providers,
		identities: providers.length ? await apiOrError<Identity[]>('/api/auth/identities') : [],
	};
};

/** The message for a refused sensitive change: the password is asked for again, or a recent sign-in. */
const refused = (status: number, body: Record<string, unknown>) =>
	status === 401 && body.error === 'invalid_credentials'
		? m.passkey_wrong_password()
		: status === 403
			? m.sign_in_again()
			: status === 429
				? m.login_locked({ minutes: Math.ceil(Number(body.retryAfter) / 60) })
				: null;

/** Calls one of the two-factor routes with the code and password from the form. */
async function send(request: Request, path: string) {
	const form = await request.formData();
	const code = String(form.get('code') ?? '');
	const password = String(form.get('password') ?? '');
	const result = await api<{ backupCodes?: string[] } | undefined>(`/api/auth/two-factor/${path}`, {
		method: 'POST',
		body: { code, password },
	});
	if (result.ok) return { ok: true as const, data: result.data };
	const message =
		refused(result.status, result.body) ??
		(result.status === 400
			? m.code_wrong()
			: result.status === 429
				? m.login_locked({ minutes: Math.ceil(Number(result.body.retryAfter) / 60) })
				: m.something_wrong());
	return { ok: false as const, failure: fail(result.status, { message }) };
}

export const actions: Actions = {
	/** Starts a sign-in with a provider that ends in linking it to this account, not in a new session. */
	link: async ({ request, cookies, url }) => {
		const provider = String((await request.formData()).get('provider') ?? '');
		const started = await api<{ url: string; binding: string }>(
			`/api/auth/oauth/${encodeURIComponent(provider)}/start`,
			{
				method: 'POST',
				body: { link: true },
			},
		);
		if (!started.ok) return fail(started.status, { message: m.provider_link_failed() });
		cookies.set('brace_oauth', started.data.binding, {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: url.protocol === 'https:',
			maxAge: 600,
		});
		// the provider's address, as the API made it; SvelteKit refuses other sites unless told
		redirect(303, started.data.url, { external: true });
	},
	unlink: async ({ request }) => {
		const form = await request.formData();
		const provider = String(form.get('provider') ?? '');
		const password = String(form.get('password') ?? '');
		const result = await api(`/api/auth/identities/${encodeURIComponent(provider)}`, {
			method: 'DELETE',
			body: { password },
		});
		if (!result.ok)
			return fail(result.status, {
				message:
					result.status === 409 ? m.provider_last() : (refused(result.status, result.body) ?? m.something_wrong()),
			});
	},
	setup: async () => {
		const result = await api('/api/auth/two-factor/setup', { method: 'POST' });
		if (!result.ok) return fail(result.status, { message: m.something_wrong() });
	},
	enable: async ({ request }) => {
		const result = await send(request, 'enable');
		return result.ok ? { backupCodes: result.data?.backupCodes } : result.failure;
	},
	codes: async ({ request }) => {
		const result = await send(request, 'backup-codes');
		return result.ok ? { backupCodes: result.data?.backupCodes } : result.failure;
	},
	disable: async ({ request }) => {
		const result = await send(request, 'disable');
		return result.ok ? { disabled: true } : result.failure;
	},
};
