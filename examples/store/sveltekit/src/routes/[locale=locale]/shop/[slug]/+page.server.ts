import type { Locale } from '@store/shared';
import { error } from '@sveltejs/kit';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, fetch }) => {
	const api = cmsApi(fetch);
	const locale = params.locale as Locale;
	const product = await api.product(locale, params.slug);
	if (!product) error(404);
	const [slugs, posts] = await Promise.all([api.productSlugs(product.id), api.postsAbout(locale, product.id)]);
	const alternates = slugs && { en: `/en/shop/${slugs.en}`, es: `/es/shop/${slugs.es}` };
	return { product, posts, alternates };
};
