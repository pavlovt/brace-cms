import { flagsSlug, flagTypes, type Issues } from '@brace-cms/schema';
import { fail, redirect } from '@sveltejs/kit';
import { type FlagList, parseFlagValue } from '#lib/flags.js';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { can } from '#lib/permissions.js';
import { api, apiOrError, type Doc, serverMessage } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	const { permissions, user } = await parent();
	const list = await apiOrError<FlagList>('/api/configuration/flags');
	const allowed = (action: 'create' | 'update' | 'publish') => can(permissions, user?.id, flagsSlug, action) === true;
	return {
		...list,
		// a change is made and published in one step, so both rights are needed
		mayChange: allowed('update') && allowed('publish'),
		mayCreate: allowed('create') && allowed('publish'),
	};
};

const text = (form: FormData, name: string) => String(form.get(name) ?? '');

/** Why the API refused a write, in words; an expired session goes to the login page. */
function refused(result: { status: number; issues?: Issues; body: Record<string, unknown> }) {
	if (result.status === 401) redirect(303, localizeHref('/login'));
	const issue = Object.values(result.issues ?? {}).flat()[0];
	const message =
		result.status === 412
			? m.flags_error_stale()
			: result.status === 403
				? m.flags_error_refused()
				: result.status === 404
					? m.flags_error_gone()
					: (serverMessage(result.body) ?? issue ?? m.flags_error_failed());
	return fail(result.status, { message });
}

/** The value a form sent for a flag of this type; `undefined` when it sent none, `null` when it doesn't fit. */
function valueFrom(form: FormData, type: string) {
	if (type === 'boolean' || !form.has('value')) return undefined;
	const parsed = parseFlagValue(type, text(form, 'value'));
	return parsed.ok ? { value: parsed.value } : null;
}

/** What a flag's entry holds that a change publishes. */
const shown = (doc: Doc) => [
	doc.type,
	doc.value,
	doc.enabled,
	doc.public,
	doc.production,
	doc.description,
	doc.overrides,
];

export const actions: Actions = {
	/** Changes a flag and publishes the change; a flag that only the config has gets its entry now. */
	change: async ({ request }) => {
		const form = await request.formData();
		const key = text(form, 'key');
		const type = text(form, 'type');
		const id = text(form, 'id');
		if (!(flagTypes as readonly string[]).includes(type)) return fail(400, { message: m.flags_error_failed() });
		const body: Record<string, unknown> = {};
		if (form.has('enabled')) body.enabled = form.get('enabled') === '1';
		const value = valueFrom(form, type);
		if (value === null)
			return fail(400, { message: type === 'number' ? m.flags_value_number() : m.flags_value_json() });
		if (value) body.value = value.value;

		if (!id) {
			const created = await api<Doc>(`/api/${flagsSlug}?publish=1`, { method: 'POST', body: { key, type, ...body } });
			return created.ok ? { changed: key } : refused(created);
		}
		const path = `/api/${flagsSlug}/${encodeURIComponent(id)}`;
		// the change is made only while the entry is still the version just read
		const found = await api<Doc>(`${path}?draft=1`);
		if (!found.ok) return refused(found);
		// publishing the change also publishes a draft that someone saved after this page was loaded
		const live = await api<Doc>(path);
		if (live.ok && JSON.stringify(shown(live.data)) !== JSON.stringify(shown(found.data)))
			return fail(412, { message: m.flags_error_stale() });
		const result = await api<Doc>(`${path}?publish=1`, {
			method: 'PATCH',
			body,
			headers: found.etag ? { 'if-match': found.etag } : {},
		});
		return result.ok ? { changed: key } : refused(result);
	},

	create: async ({ request }) => {
		const form = await request.formData();
		const key = text(form, 'key');
		const type = text(form, 'type');
		if (!(flagTypes as readonly string[]).includes(type)) return fail(400, { message: m.flags_error_failed() });
		const value = valueFrom(form, type);
		if (value === null)
			return fail(400, { message: type === 'number' ? m.flags_value_number() : m.flags_value_json() });
		const description = text(form, 'description').trim();
		const body = {
			key,
			type,
			// a boolean flag starts as asked; for the others the value is what the flag is set to
			enabled: type === 'boolean' ? form.get('enabled') === '1' : true,
			...(value ? { value: value.value } : {}),
			...(description ? { description } : {}),
			...(form.get('public') === '1' ? { public: true } : {}),
			...(form.get('production') === '1' ? { production: true } : {}),
		};
		const result = await api<Doc>(`/api/${flagsSlug}?publish=1`, { method: 'POST', body });
		return result.ok ? { created: key } : refused(result);
	},
};
