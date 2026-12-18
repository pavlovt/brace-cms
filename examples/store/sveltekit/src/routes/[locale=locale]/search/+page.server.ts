import type { Locale } from '@store/shared';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, url, fetch }) => {
	const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
	return { q, results: await cmsApi(fetch).search(params.locale as Locale, q) };
};
