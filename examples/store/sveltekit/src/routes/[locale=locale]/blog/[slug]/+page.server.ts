import type { Locale } from '@store/shared';
import { error } from '@sveltejs/kit';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, fetch }) => {
	const api = cmsApi(fetch);
	const post = await api.post(params.locale as Locale, params.slug);
	if (!post) error(404);
	const slugs = await api.postSlugs(post.id);
	return { post, alternates: slugs && { en: `/en/blog/${slugs.en}`, es: `/es/blog/${slugs.es}` } };
};
