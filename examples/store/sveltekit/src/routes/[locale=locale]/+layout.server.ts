import type { Locale } from '@store/shared';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, fetch }) => {
	const api = cmsApi(fetch);
	const locale = params.locale as Locale;
	const [settings, pages] = await Promise.all([api.settings(locale), api.pages(locale)]);
	return {
		locale,
		settings,
		header: pages.filter((p) => p.menu === 'header'),
		footer: pages.filter((p) => p.menu === 'footer'),
	};
};
