import { fail } from '@sveltejs/kit';
import { api, apiOrError } from '#lib/server/api.js';
import type { MediaItem, MediaList } from '#lib/media.js';
import type { Actions, PageServerLoad } from './$types';

const limit = 40;

/** An entry that holds a file, as the API lists it when it refuses to delete the file. */
type UsedBy = { collection: string; id: string; title: string; status: string; fields: string[] };

export const load: PageServerLoad = async ({ url }) => {
	const q = url.searchParams.get('q') ?? '';
	const page = Number(url.searchParams.get('page')) || 1;
	const query = new URLSearchParams({ limit: String(limit), page: String(page) });
	if (q) query.set('q', q);
	// '*' stands for any folder, as '' already means the files in none
	const folder = url.searchParams.get('folder') ?? '*';
	const tag = url.searchParams.get('tag') ?? '';
	if (folder !== '*') query.set('folder', folder);
	if (tag) query.set('tag', tag);
	const [list, folders, tags] = await Promise.all([
		apiOrError<MediaList>(`/api/media?${query}`),
		apiOrError<{ name: string; count: number }[]>('/api/media/folders'),
		apiOrError<{ name: string; count: number }[]>('/api/media/tags'),
	]);
	return { list, q, folder, tag, folders, tags };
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
				folder: String(form.get('folder') ?? ''),
				tags: String(form.get('tags') ?? '').split(','),
				// an unticked box sends nothing, so the box is always there for those who may save
				private: form.get('private') === 'on',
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
		// a file that entries use is kept, and the ones the caller may see are shown
		if (!result.ok && result.body.error === 'referenced') {
			return fail(409, { id, used: { docs: result.body.docs as UsedBy[], total: Number(result.body.total) } });
		}
		if (!result.ok) return fail(result.status);
		return { deleted: id };
	},
};
