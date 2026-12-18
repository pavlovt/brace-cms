import type { Locale } from './locales.js';
import type { Money, Product } from './types.js';

const tags: Record<Locale, string> = { en: 'en-GB', es: 'es-ES' };

/** `1290` EUR as `€12.90` or `12,90 €`, by language. The CMS keeps money in the smallest unit. */
export function formatMoney(money: Money, locale: Locale): string {
	return new Intl.NumberFormat(tags[locale], { style: 'currency', currency: money.currency }).format(money.amount / 100);
}

/** A `YYYY-MM-DD` date as `20 November 2026` or `20 de noviembre de 2026`; the same day in every time zone. */
export function formatDate(date: string, locale: Locale): string {
	const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
	if (Number.isNaN(day.getTime())) return date;
	return new Intl.DateTimeFormat(tags[locale], { dateStyle: 'long', timeZone: 'UTC' }).format(day);
}

/** The lowest price of a product and its variants, and whether the variants differ in price. */
export function priceRange(product: Product): { from: Money; varies: boolean } {
	const prices = [product.price, ...(product.variants ?? []).map((v) => v.price ?? product.price)];
	const variantPrices = (product.variants ?? []).map((v) => v.price ?? product.price);
	const all = variantPrices.length ? variantPrices : prices;
	const from = all.reduce((low, p) => (p.amount < low.amount ? p : low), all[0]);
	return { from, varies: all.some((p) => p.amount !== from.amount) };
}

/** How many can be bought: null when the stock is not counted (as many as you like), 0 when sold out. */
export function stockOf(product: Product, variant?: string): number | null {
	if (product.variants?.length) {
		const one = product.variants.find((v) => v.name === variant);
		return one ? (one.stock ?? null) : null;
	}
	return product.stock ?? null;
}

/** Whether nothing can be bought: no stock left, or every variant is sold out. */
export const soldOut = (product: Product): boolean =>
	product.variants?.length ? product.variants.every((v) => v.stock === 0) : product.stock === 0;

/** The address of a picture of the CMS, which the browser fetches from the CMS itself (`base` is its public address). */
export const mediaUrl = (base: string, media: { url: string } | null | undefined): string | undefined =>
	media ? base.replace(/\/+$/, '') + media.url : undefined;
