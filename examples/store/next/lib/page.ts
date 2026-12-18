import { isLocale, locales, pageTitle, type Locale, type Settings } from '@store/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { api, siteUrl } from './cms';

/** The language of the address, or the site's "not found". */
export function localeOf(value: string): Locale {
	if (!isLocale(value)) notFound();
	return value;
}

/** Read once per request, however many components ask. */
export const settingsOf = cache((locale: Locale) => api.settings(locale));
export const pagesOf = cache((locale: Locale) => api.pages(locale));

export type Alternates = Record<Locale, string>;

/** The same address in every language, for a page whose address differs only by the language. */
export const sameIn = (path: string, search = ''): Alternates =>
	Object.fromEntries(locales.map((l) => [l, `/${l}${path ? `/${path}` : ''}${search}`])) as Alternates;

/** `<title>`, description, canonical and the links to the translations of a page. */
export async function metadataOf(
	locale: Locale,
	alternates: Alternates,
	title?: string,
	description?: string,
): Promise<Metadata> {
	const settings: Settings = await settingsOf(locale);
	const path = (l: Locale) => alternates[l].split('?')[0];
	return {
		metadataBase: new URL(siteUrl),
		title: { absolute: pageTitle(title, settings.siteName) },
		...(description ? { description } : {}),
		alternates: {
			canonical: path(locale),
			languages: { ...Object.fromEntries(locales.map((l) => [l, path(l)])), 'x-default': path('en') },
		},
	};
}

/** The first value of a query parameter. */
export const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
/** A page number from the query: a whole number from 1, else 1. */
export const pageNumber = (value: string | string[] | undefined) => {
	const n = Number(first(value));
	return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
};
export type Params<T = object> = { params: Promise<{ locale: string } & T> };
export type Search = { searchParams: Promise<Record<string, string | string[] | undefined>> };
