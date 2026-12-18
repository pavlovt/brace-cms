import { locales, pageTitle, type Locale } from '@store/shared';

interface Seo {
	locale: Locale;
	siteName: string;
	/** The address of this page in each language. */
	alternates: Record<Locale, string>;
	title?: string;
	description?: string;
}

/**
 * `<title>`, description, canonical and the links to the translations of a page; also the language of `<html>`.
 * A function follows the state it reads, for a page that changes without being drawn again.
 */
export function useSeo(seo: Seo | (() => Seo)) {
	const site = String(useRuntimeConfig().public.siteUrl).replace(/\/+$/, '');
	useHead(() => {
		const opts = typeof seo === 'function' ? seo() : seo;
		const path = (l: Locale) => site + opts.alternates[l].split('?')[0];
		return {
			htmlAttrs: { lang: opts.locale },
			title: pageTitle(opts.title, opts.siteName),
			meta: opts.description ? [{ name: 'description', content: opts.description }] : [],
			link: [
				{ rel: 'canonical', href: path(opts.locale) },
				...locales.map((l) => ({ rel: 'alternate' as const, hreflang: l, href: path(l) })),
				{ rel: 'alternate' as const, hreflang: 'x-default', href: path('en') },
			],
		};
	});
}

/** The same address in every language, for a page whose address differs only by the language. */
export const sameIn = (path: string, search = ''): Record<Locale, string> =>
	Object.fromEntries(locales.map((l) => [l, `/${l}${path ? `/${path}` : ''}${search}`])) as Record<Locale, string>;
