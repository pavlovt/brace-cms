import { error, fail, redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { m } from '#lib/paraglide/messages.js';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

type Limits = { perMinute?: number; perDay?: number };
type Bounds = { min: number; max: number };

/** The AI config as `GET /api/configuration` gives it to admins: the key's name and whether it is set, never its value. */
export type AiSettings = {
	provider: string;
	model: string;
	baseUrl: string | null;
	apiKeyEnv: string | null;
	keySet: boolean | null;
	roles: string[];
	limits: {
		config: Required<Limits>;
		stored: Limits;
		effective: Required<Limits>;
		bounds: { perMinute: Bounds; perDay: Bounds };
	};
};

export const load: PageServerLoad = async () => {
	const { ai } = await apiOrError<{ ai: AiSettings | null }>('/api/configuration');
	// the tab is only for a config with `ai`; the API says so
	if (!ai) error(404, m.not_found());
	return { ai };
};

/** A whole number from a field, undefined when it is empty, NaN when it isn't one. */
const whole = (form: FormData, name: string) => {
	const text = String(form.get(name) ?? '').trim();
	if (text === '') return undefined;
	return /^\d+$/.test(text) ? Number(text) : Number.NaN;
};

export const actions: Actions = {
	/** The default limits for everyone: a field left empty comes from the config again. */
	save: async ({ request }) => {
		const form = await request.formData();
		const values = { perMinute: whole(form, 'perMinute'), perDay: whole(form, 'perDay') };
		const bad = Object.entries(values)
			.filter(([, value]) => Number.isNaN(value))
			.map(([name]) => name);
		if (bad.length) return fail(400, { bad, message: m.ai_config_invalid() });
		const result = await api('/api/configuration/ai', {
			method: 'PUT',
			body: Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)),
		});
		if (!result.ok) {
			if (result.status === 401) redirect(303, localizeHref('/login'));
			// only a refusal of the values is "invalid"; a missing right or a failing server is another thing
			return fail(result.status, {
				bad: Object.keys(result.issues ?? {}),
				message: result.status === 400 || result.status === 422 ? m.ai_config_invalid() : m.ai_config_failed(),
			});
		}
		return { saved: true };
	},
	/** Back to the config's limits. */
	reset: async () => {
		const result = await api('/api/configuration/ai', { method: 'PUT', body: {} });
		if (!result.ok) {
			if (result.status === 401) redirect(303, localizeHref('/login'));
			return fail(result.status, { bad: [], message: m.ai_config_failed() });
		}
		return { reset: true };
	},
};
