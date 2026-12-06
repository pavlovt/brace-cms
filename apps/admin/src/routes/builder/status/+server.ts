import { json } from '@sveltejs/kit';
import { apiOrError } from '#lib/server/api.js';
import type { BuilderInfo } from '#lib/builder.js';
import type { RequestHandler } from './$types';

/** Asked after saving, until the restarted server has read the new file. */
export const GET: RequestHandler = async () => {
	const { loaded, current } = await apiOrError<BuilderInfo>('/api/builder');
	return json({ pending: loaded !== current });
};
