import { error, json } from '@sveltejs/kit';
import { api } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/**
 * Takes or keeps the lock on an entry, or lets it go with `?release=1`, which a page being closed
 * can only send as a POST. `entry` is the id of a single entry, whose page doesn't name it.
 */
export const POST: RequestHandler = async ({ params, url, locals }) => {
	if (!locals.user) error(401);
	const id = url.searchParams.get('entry') ?? params.id;
	const path = `/api/${encodeURIComponent(params.collection)}/${encodeURIComponent(id)}/lock`;
	if (url.searchParams.has('release')) {
		await api(path, { method: 'DELETE' });
		return json({ lockedBy: null });
	}
	const result = await api<{ lockedBy: unknown }>(url.searchParams.has('takeover') ? `${path}?takeover=1` : path, {
		method: 'POST',
	});
	if (result.ok) return json({ mine: true });
	return json({ mine: false, lockedBy: result.status === 409 ? result.body.lockedBy : null });
};
