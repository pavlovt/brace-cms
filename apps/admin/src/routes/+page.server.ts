import { apiOrError, type ListResult } from '#lib/server/api.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ fetch, parent }) => {
	const { collections } = await parent();
	const totals = await Promise.all(
		collections.map(async (c) => (await apiOrError<ListResult>(fetch, `/api/${c.slug}?limit=1`)).total),
	);
	return { totals: Object.fromEntries(collections.map((c, i) => [c.slug, totals[i]])) };
};
