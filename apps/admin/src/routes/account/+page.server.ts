import { fail } from '@sveltejs/kit';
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

export const load: PageServerLoad = async () => {
	const status = await api<{ passkeys?: boolean }>('/api/auth/status');
	return { twoFactor: await apiOrError<TwoFactorInfo>('/api/auth/two-factor'), passkeys: status.ok && !!status.data.passkeys };
};

/** Calls one of the two-factor routes with the code from the form. */
async function send(request: Request, path: string) {
	const code = String((await request.formData()).get('code') ?? '');
	const result = await api<{ backupCodes?: string[] } | undefined>(`/api/auth/two-factor/${path}`, { method: 'POST', body: { code } });
	if (result.ok) return { ok: true as const, data: result.data };
	const message =
		result.status === 400
			? m.code_wrong()
			: result.status === 429
				? m.login_locked({ minutes: Math.ceil(Number(result.body.retryAfter) / 60) })
				: m.something_wrong();
	return { ok: false as const, failure: fail(result.status, { message }) };
}

export const actions: Actions = {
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
