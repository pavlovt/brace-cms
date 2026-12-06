import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { BuilderInfo, Preview } from '#lib/builder.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	model: await apiOrError<BuilderInfo>('/api/builder'),
	locales: (await apiOrError<{ locales: unknown[] }>('/api/locales')).locales.length,
	/** The collection to edit; null for a new one. */
	slug: url.searchParams.get('collection'),
});

/** The change the page sends: `{ base, collections, renames }`, as the API takes it. */
async function change(request: Request): Promise<unknown> {
	try {
		return JSON.parse(String((await request.formData()).get('change')));
	} catch {
		return null;
	}
}

export const actions: Actions = {
	preview: async ({ request }) => {
		const result = await api<Preview>('/api/builder/preview', { method: 'POST', body: await change(request) });
		if (!result.ok) return fail(result.status, { message: String(result.body.message ?? result.body.error) });
		return { preview: result.data };
	},
	save: async ({ request }) => {
		const result = await api('/api/builder', { method: 'PUT', body: await change(request) });
		if (!result.ok) return fail(result.status, { message: String(result.body.message ?? result.body.error) });
		return { saved: true };
	},
};
