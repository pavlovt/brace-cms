import type { Locale } from '@store/shared';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, url, fetch }) => {
	const n = Number(url.searchParams.get('page'));
	const page = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
	return { posts: await cmsApi(fetch).posts(params.locale as Locale, { page, limit: 9 }) };
};
