import { fail } from '@sveltejs/kit';
import type { Issues } from '@brace-cms/schema';
import { api, apiOrError } from '#lib/server/api.js';
import type { Actions, PageServerLoad } from './$types';

export type ApiKeyInfo = {
	id: string;
	name: string;
	prefix: string;
	access: 'read' | 'write';
	collections: string[] | null;
	/** May read the status of the environment, and nothing else of the admin's. */
	environment: boolean;
	createdAt: string;
	lastUsedAt: string | null;
};

export const load: PageServerLoad = async () => ({ keys: await apiOrError<ApiKeyInfo[]>('/api/keys') });

export const actions: Actions = {
	create: async ({ request }) => {
		const form = await request.formData();
		const collections = form.getAll('collections').map(String);
		const values = {
			name: String(form.get('name') ?? ''),
			access: String(form.get('access') ?? 'read'),
			// nothing checked means every collection
			collections: collections.length ? collections : null,
			environment: form.get('environment') === 'on',
		};
		const result = await api<ApiKeyInfo & { key: string }>('/api/keys', { method: 'POST', body: values });
		if (!result.ok) return fail(result.status, { values, issues: result.issues ?? ({} as Issues) });
		return { created: { name: result.data.name, key: result.data.key } };
	},
	revoke: async ({ request }) => {
		const id = (await request.formData()).get('id');
		if (typeof id !== 'string') return fail(400);
		const result = await api(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { revoked: true };
	},
};
