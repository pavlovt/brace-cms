import type { Locale } from '@store/shared';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, fetch }) => {
	const api = cmsApi(fetch);
	const locale = params.locale as Locale;
	const [featured, posts] = await Promise.all([
		api.products(locale, { featured: true, limit: 5 }),
		api.posts(locale, { limit: 3 }),
	]);
	return { featured: featured.docs, posts: posts.docs };
};
