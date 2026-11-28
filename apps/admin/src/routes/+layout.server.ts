import { isHttpError } from '@sveltejs/kit';
import type { Collection } from '@brace-cms/schema';
import { apiOrError } from '#lib/server/api.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ fetch }) => {
	try {
		return { collections: await apiOrError<Collection[]>(fetch, '/api/collections'), apiError: null };
	} catch (e) {
		// an error thrown by the root layout skips +error.svelte, so show it inside the layout
		if (isHttpError(e)) return { collections: [] as Collection[], apiError: e.body.message };
		throw e;
	}
};
