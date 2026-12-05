import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { MediaItem, MediaList } from '#lib/media.js';
import type { Actions, PageServerLoad } from './$types';

const limit = 40;

export const load: PageServerLoad = async ({ url }) => {
	const q = url.searchParams.get('q') ?? '';
	const page = Number(url.searchParams.get('page')) || 1;
	const query = new URLSearchParams({ limit: String(limit), page: String(page) });
	if (q) query.set('q', q);
	return { list: await apiOrError<MediaList>(`/api/media?${query}`), q };
};

/** A number from 0 to 1 sent by the focal point picker, or null for the centre. */
const fraction = (value: FormDataEntryValue | null) => {
	const n = Number(value);
	return value === null || value === '' || !Number.isFinite(n) ? null : Math.min(1, Math.max(0, n));
};

export const actions: Actions = {
	update: async ({ request }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const result = await api<MediaItem>(`/api/media/${encodeURIComponent(id)}`, {
			method: 'PATCH',
			body: {
				alt: String(form.get('alt') ?? ''),
				focalX: fraction(form.get('focalX')),
				focalY: fraction(form.get('focalY')),
				// the checkbox only appears for files that are still the site's own
				...(form.get('shared') === 'on' ? { shared: true } : {}),
			},
		});
		if (!result.ok) return fail(result.status, { issues: result.issues ?? {} });
		return { updated: result.data.id };
	},
	delete: async ({ request }) => {
		const id = String((await request.formData()).get('id') ?? '');
		const result = await api(`/api/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
		if (!result.ok) return fail(result.status);
		return { deleted: id };
	},
};
