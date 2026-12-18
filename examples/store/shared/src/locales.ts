// The languages of the store. The first is the default one; the CMS has the same list in `localization`.
export const locales = ['en', 'es'] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = 'en';

export const isLocale = (value: unknown): value is Locale => locales.includes(value as Locale);

/** The language of an `Accept-Language` header: the first one the store has, else the default. */
export function pickLocale(acceptLanguage: string | null | undefined): Locale {
	for (const part of (acceptLanguage ?? '').split(',')) {
		const code = part.split(';')[0].trim().slice(0, 2).toLowerCase();
		if (isLocale(code)) return code;
	}
	return defaultLocale;
}

/** An address inside the site, in a language: `href('es', 'shop', 'x')` is `/es/shop/x`. */
export function href(locale: Locale, ...parts: (string | number)[]): string {
	const rest = parts
		.map((part) => String(part).replace(/^\/+|\/+$/g, ''))
		.filter(Boolean)
		.join('/');
	return rest ? `/${locale}/${rest}` : `/${locale}`;
}
