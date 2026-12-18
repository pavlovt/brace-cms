import type { Api } from './api.js';
import { href, locales, type Locale } from './locales.js';

const xml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const robotsTxt = (siteUrl: string) =>
	`User-agent: *\nAllow: /\nDisallow: /*/cart\nSitemap: ${siteUrl.replace(/\/+$/, '')}/sitemap.xml\n`;

/** A sitemap of every page of the store in every language, each with its translations as `xhtml:link`s. */
export async function sitemapXml(api: Api, siteUrl: string): Promise<string> {
	const root = siteUrl.replace(/\/+$/, '');
	// a page is the same entry in every language, so its address in each is found by the id
	const groups: Record<Locale, string>[] = [];
	const fixed = ['', 'shop', 'blog', 'contact', 'search'];
	for (const path of fixed) groups.push(Object.fromEntries(locales.map((l) => [l, href(l, path)])) as Record<Locale, string>);

	const sections = [
		{ section: 'shop', list: (l: Locale) => api.products(l, { limit: 100 }).then((r) => r.docs) },
		{ section: 'blog', list: (l: Locale) => api.posts(l, { limit: 100 }).then((r) => r.docs) },
		{ section: '', list: (l: Locale) => api.pages(l) },
	];
	for (const { section, list } of sections) {
		const byLocale = await Promise.all(locales.map(async (l) => [l, await list(l)] as const));
		const ids = new Set(byLocale.flatMap(([, docs]) => docs.map((d) => d.id)));
		for (const id of ids) {
			const urls: Partial<Record<Locale, string>> = {};
			for (const [l, docs] of byLocale) {
				const doc = docs.find((d) => d.id === id);
				if (doc) urls[l] = href(l, section, doc.slug);
			}
			groups.push(urls as Record<Locale, string>);
		}
	}
	const entries = groups.flatMap((urls) => {
		const alts = Object.entries(urls)
			.map(([l, path]) => `<xhtml:link rel="alternate" hreflang="${l}" href="${xml(root + path)}"/>`)
			.join('');
		return Object.values(urls).map((path) => `<url><loc>${xml(root + path)}</loc>${alts}</url>`);
	});
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${entries.join('')}</urlset>\n`;
}
