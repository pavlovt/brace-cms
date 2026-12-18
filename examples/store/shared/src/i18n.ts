import type { Locale } from './locales.js';
import { en, type Messages } from './messages-en.js';
import { es } from './messages-es.js';

export const messages: Record<Locale, Messages> = { en, es };

/** Fills `{name}` in a message: `fill('Only {n} left', { n: 3 })`. */
export const fill = (text: string, values: Record<string, string | number> = {}) =>
	text.replace(/\{(\w+)\}/g, (whole, key) => (Object.hasOwn(values, key) ? String(values[key]) : whole));
