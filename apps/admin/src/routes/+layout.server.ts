import { isHttpError } from '@sveltejs/kit';
import type { Collection } from '@brace-cms/schema';
import { apiOrError } from '#lib/server/api.js';
import type { LayoutServerLoad } from './$types';

/** The languages of the content: none, unless the config has `localization`. */
export type ContentLocales = { defaultLocale: string | null; locales: { code: string; dir: 'ltr' | 'rtl' }[] };
const noLocales: ContentLocales = { defaultLocale: null, locales: [] };

export const load: LayoutServerLoad = async ({ locals }) => {
	const { user, outside, permissions, apiError, sites, site, twoFactorSetup, builder, visitors, ai, shop, links } =
		locals;
	// the API refuses these lists until two-factor login is set up
	if (!user || apiError || twoFactorSetup)
		return {
			builder,
			visitors,
			ai,
			shop,
			links,
			twoFactorSetup,
			user,
			outside,
			permissions,
			collections: [] as Collection[],
			hasForms: false,
			contentLocales: noLocales,
			sites,
			site,
			apiError,
		};
	try {
		const collections = await apiOrError<Collection[]>('/api/collections');
		const contentLocales = await apiOrError<ContentLocales>('/api/locales');
		// the menu shows Forms only when there are some
		const hasForms = !!permissions?.forms && (await apiOrError<unknown[]>('/api/forms')).length > 0;
		return {
			builder,
			visitors,
			ai,
			shop,
			links,
			twoFactorSetup,
			user,
			outside,
			permissions,
			collections,
			hasForms,
			contentLocales,
			sites,
			site,
			apiError: null,
		};
	} catch (e) {
		// an error thrown by the root layout skips +error.svelte, so show it inside the layout
		if (isHttpError(e))
			return {
				builder,
				visitors,
				ai,
				shop,
				links,
				twoFactorSetup,
				user,
				outside,
				permissions,
				collections: [] as Collection[],
				hasForms: false,
				contentLocales: noLocales,
				sites,
				site,
				apiError: e.body.message,
			};
		throw e;
	}
};
