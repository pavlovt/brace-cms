import { href, locales, type Locale } from './locales.js';
import type { Slugs } from './types.js';

export interface Alternate {
	hreflang: string;
	href: string;
}

/**
 * The `<link rel="alternate" hreflang>` entries of a page, and its canonical address: the page in every language.
 * `path` makes the address of the page in a language, such as `(l) => href(l, 'shop', slugs[l])`.
 */
export function alternates(siteUrl: string, path: (locale: Locale) => string): Alternate[] {
	const root = siteUrl.replace(/\/+$/, '');
	return locales.map((l) => ({ hreflang: l, href: `${root}${path(l)}` }));
}

/** The address of a page in each language when it is `/<locale>/<section>/<slug>`. */
export const inEachLocale = (section: string, slugs: Slugs) => (l: Locale) => href(l, section, slugs[l]);

export const pageTitle = (title: string | undefined, siteName: string) => (title ? `${title} · ${siteName}` : siteName);
