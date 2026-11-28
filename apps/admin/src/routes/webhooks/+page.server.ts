import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type Webhook = {
	id: string;
	name: string;
	url: string;
	events: string[];
	secret: string;
	enabled: boolean;
	createdAt: string;
};

export const load: PageServerLoad = async () => ({ webhooks: await apiOrError<Webhook[]>('/api/webhooks') });

const idOf = (form: FormData) => encodeURIComponent(String(form.get('id') ?? ''));

export const actions: Actions = {
	create: async ({ request }) => {
		const form = await request.formData();
		const values = {
			name: String(form.get('name') ?? ''),
			url: String(form.get('url') ?? ''),
			events: form.getAll('events').map(String),
		};
		const result = await api<Webhook>('/api/webhooks', { method: 'POST', body: values });
		if (!result.ok) return fail(result.status, { values, issues: result.issues ?? {} });
		return { created: result.data.id };
	},
	toggle: async ({ request }) => {
		const form = await request.formData();
		const result = await api(`/api/webhooks/${idOf(form)}`, {
			method: 'PATCH',
			body: { enabled: form.get('enabled') === 'true' },
		});
		return result.ok ? { toggled: true } : fail(result.status);
	},
	test: async ({ request }) => {
		const result = await api(`/api/webhooks/${idOf(await request.formData())}/test`, { method: 'POST' });
		return result.ok ? { tested: true } : fail(result.status);
	},
	delete: async ({ request }) => {
		const result = await api(`/api/webhooks/${idOf(await request.formData())}`, { method: 'DELETE' });
		return result.ok ? { deleted: true } : fail(result.status);
	},
	resend: async ({ request }) => {
		const delivery = encodeURIComponent(String((await request.formData()).get('delivery') ?? ''));
		const result = await api(`/api/webhooks/deliveries/${delivery}/resend`, { method: 'POST' });
		return result.ok ? { resent: true } : fail(result.status);
	},
};
