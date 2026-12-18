import { fail } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { Issues } from '@brace-cms/schema';
import { m } from '#lib/paraglide/messages.js';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

/** A user's own AI limits and switch; what is not set comes from the defaults. */
export type UserAi = { perMinute?: number; perDay?: number; off?: boolean };
export type UserInfo = { id: string; email: string; role: string; createdAt: string; twoFactor: boolean; ai: UserAi };
/** What the AI limits dialog needs from the config: the limits a user without their own has, and the bounds. */
export type AiDefaults = {
	effective: { perMinute: number; perDay: number };
	bounds: { perMinute: { min: number; max: number }; perDay: { min: number; max: number } };
};
export type InviteInfo = {
	id: string;
	email: string;
	role: string;
	reset: boolean;
	createdBy: string | null;
	expiresAt: string;
	createdAt: string;
};
export type RoleInfo = { name: string; label: string | null; builtIn: boolean };

export const load: PageServerLoad = async ({ locals }) => {
	const list = await apiOrError<{
		users: UserInfo[];
		invites: InviteInfo[];
		roles: RoleInfo[];
		twoFactorRequired: boolean;
	}>('/api/users');
	// the limits are only for a config with `ai`
	const config = locals.ai ? await apiOrError<{ ai: { limits: AiDefaults } | null }>('/api/configuration') : null;
	return { ...list, aiDefaults: config?.ai?.limits ?? null };
};

const idOf = async (request: Request) => encodeURIComponent(String((await request.formData()).get('id') ?? ''));

/** The link the invited person opens; the token in it is shown only this once. */
// resolve() gives a path relative to this page, which the page's URL makes absolute
const linkFor = (url: URL, token: string) => new URL(resolve('/invite/[token]', { token }), url).href;

export const actions: Actions = {
	invite: async ({ request, url }) => {
		const form = await request.formData();
		const values = { email: String(form.get('email') ?? ''), role: String(form.get('role') ?? '') };
		const result = await api<InviteInfo & { token: string }>('/api/users/invites', { method: 'POST', body: values });
		if (!result.ok) return fail(result.status, { values, issues: result.issues ?? ({} as Issues) });
		return { link: { email: result.data.email, reset: false, url: linkFor(url, result.data.token) } };
	},
	reset: async ({ request, url }) => {
		const result = await api<InviteInfo & { token: string }>(`/api/users/${await idOf(request)}/reset`, {
			method: 'POST',
		});
		if (!result.ok) return fail(result.status, { message: m.load_failed() });
		return { link: { email: result.data.email, reset: true, url: linkFor(url, result.data.token) } };
	},
	role: async ({ request }) => {
		const form = await request.formData();
		const id = encodeURIComponent(String(form.get('id') ?? ''));
		const result = await api(`/api/users/${id}`, { method: 'PATCH', body: { role: String(form.get('role') ?? '') } });
		if (!result.ok) return fail(result.status, { message: result.status === 409 ? m.last_admin() : m.load_failed() });
		return { roleChanged: true };
	},
	remove: async ({ request }) => {
		const result = await api(`/api/users/${await idOf(request)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status, { message: result.status === 409 ? m.last_admin() : m.load_failed() });
		return { removed: true };
	},
	resetTwoFactor: async ({ request }) => {
		const result = await api(`/api/users/${await idOf(request)}/two-factor`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status, { message: m.something_wrong() });
		return { twoFactorReset: true };
	},
	requireTwoFactor: async ({ request }) => {
		const required = (await request.formData()).get('required') === 'on';
		const result = await api('/api/users/two-factor', { method: 'PUT', body: { required } });
		if (!result.ok)
			return fail(result.status, {
				message: result.status === 409 ? m.two_factor_required_own() : m.something_wrong(),
			});
		return { twoFactorRequired: required };
	},
	/** A user's own AI limits and switch; a field left empty uses the default. */
	ai: async ({ request }) => {
		const form = await request.formData();
		const id = encodeURIComponent(String(form.get('id') ?? ''));
		const body: Record<string, unknown> = {};
		for (const name of ['perMinute', 'perDay']) {
			const text = String(form.get(name) ?? '').trim();
			if (text === '') continue;
			if (!/^\d+$/.test(text)) return fail(400, { message: m.ai_user_invalid() });
			body[name] = Number(text);
		}
		if (form.get('off') === 'on') body.off = true;
		const result = await api(`/api/users/${id}/ai`, { method: 'PUT', body });
		if (!result.ok)
			return fail(result.status, { message: result.status === 400 ? m.ai_user_invalid() : m.something_wrong() });
		return { aiSaved: true };
	},
	/** Back to the defaults. */
	aiClear: async ({ request }) => {
		const result = await api(`/api/users/${await idOf(request)}/ai`, { method: 'PUT', body: {} });
		if (!result.ok) return fail(result.status, { message: m.something_wrong() });
		return { aiCleared: true };
	},
	revoke: async ({ request }) => {
		const result = await api(`/api/users/invites/${await idOf(request)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status, { message: m.load_failed() });
		return { revoked: true };
	},
};
