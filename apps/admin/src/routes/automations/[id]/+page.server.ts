import { error, fail, redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { api, apiOrError } from '#lib/server/api.js';
import type { AutomationInfo, AutomationRun, AutomationTest } from '#lib/automations.js';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import type { Actions, PageServerLoad } from './$types';

const example = {
	name: 'New automation',
	enabled: false,
	as: 'editor',
	on: { event: 'manual', collection: '' },
	do: [{ publish: true }],
};

export const load: PageServerLoad = async ({ params, parent }) => {
	const all = await apiOrError<AutomationInfo[]>('/api/automations');
	if (params.id === 'new') {
		const { collections } = await parent();
		const first = collections[0]?.slug ?? '';
		return {
			automation: null,
			runs: [],
			text: JSON.stringify({ ...example, on: { ...example.on, collection: first } }, null, '\t'),
		};
	}
	const automation = all.find((a) => a.id === params.id);
	if (!automation) error(404, m.not_found());
	const runs = await apiOrError<AutomationRun[]>(`/api/automations/${encodeURIComponent(automation.id)}/runs`);
	return { automation, runs, text: JSON.stringify(automation.definition, null, '\t') };
};

const parse = (text: string): { value: unknown } | undefined => {
	try {
		return { value: JSON.parse(text) };
	} catch {
		return undefined;
	}
};

/** What the form holds; the issues are said above the editor. */
async function read(request: Request) {
	const form = await request.formData();
	const text = String(form.get('definition') ?? '');
	return { form, text, parsed: parse(text) };
}

const refused = (status: number, text: string, issues: string[]) =>
	fail(status, { text, issues, test: null as AutomationTest | null });

export const actions: Actions = {
	save: async ({ params, request }) => {
		const { text, parsed } = await read(request);
		if (!parsed) return refused(400, text, [m.automation_bad_json()]);
		const isNew = params.id === 'new';
		const result = await api<AutomationInfo>(
			isNew ? '/api/automations' : `/api/automations/${encodeURIComponent(params.id)}`,
			{
				method: isNew ? 'POST' : 'PATCH',
				body: parsed.value,
			},
		);
		if (!result.ok) return refused(result.status, text, result.issues?.[''] ?? [`API error ${result.status}`]);
		if (isNew) redirect(303, localizeHref(resolve('/automations/[id]', { id: result.data.id })));
		return { saved: true };
	},
	test: async ({ request }) => {
		const { form, text, parsed } = await read(request);
		const sample = String(form.get('sample') ?? '').trim();
		const data = sample ? parse(sample) : { value: {} };
		if (!parsed || !data) return refused(400, text, [m.automation_bad_json()]);
		const result = await api<AutomationTest>('/api/automations/test', {
			method: 'POST',
			body: { automation: parsed.value, id: String(form.get('entry') ?? '').trim() || undefined, form: data.value },
		});
		if (!result.ok) {
			return refused(
				result.status,
				text,
				result.issues?.[''] ?? [result.status === 404 ? m.automation_no_entry() : `API error ${result.status}`],
			);
		}
		return { text, issues: [] as string[], test: result.data };
	},
	delete: async ({ params }) => {
		const result = await api(`/api/automations/${encodeURIComponent(params.id)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		redirect(303, localizeHref(resolve('/automations')));
	},
};
