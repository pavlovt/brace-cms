import type { Locale } from '@store/shared';
import { error } from '@sveltejs/kit';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, fetch }) => {
	const api = cmsApi(fetch);
	const locale = params.locale as Locale;
	const page = await api.page(locale, params.slug);
	if (!page) error(404);
	const [slugs, faqs] = await Promise.all([api.pageSlugs(page.id), page.template === 'faq' ? api.faqs(locale) : []]);
	return { page, faqs, alternates: slugs && { en: `/en/${slugs.en}`, es: `/es/${slugs.es}` } };
};
