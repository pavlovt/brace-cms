// Money: an amount in the smallest unit of a currency and the currency's code, never a decimal. These helpers turn
// that into text and back with whole-number arithmetic, so no amount is ever rounded by a float.

/** What a `money` field stores: `{ amount: 1250, currency: 'EUR' }` is 12.50 euro. */
export type Money = { amount: number; currency: string };

/**
 * An ISO 4217 code: three capital letters. Only the shape is checked, not a list of currencies, so that a value
 * that one server accepted is accepted by another whatever its ICU data holds.
 */
export const currencyCode = /^[A-Z]{3}$/;

export const isCurrencyCode = (value: unknown): value is string =>
	typeof value === 'string' && currencyCode.test(value);

/** Whether `value` is exactly `{ amount, currency }`: a safe integer and a currency code, and no other key. */
export function isMoney(value: unknown): value is Money {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== 2 || !keys.includes('amount') || !keys.includes('currency')) return false;
	const { amount, currency } = value as Record<string, unknown>;
	return Number.isSafeInteger(amount) && isCurrencyCode(currency);
}

const digitsCache = new Map<string, number>();

/** The digits after the decimal point that a currency has: 2 for USD, 0 for JPY, 3 for KWD. 2 for a code Intl doesn't know. */
export function currencyDigits(currency: string): number {
	if (!isCurrencyCode(currency)) return 2;
	let digits = digitsCache.get(currency);
	if (digits === undefined) {
		try {
			digits =
				new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
		} catch {
			digits = 2;
		}
		// at most 17 576 codes can be asked for, but a long-running server needn't keep them all
		if (digitsCache.size >= 500) digitsCache.clear();
		digitsCache.set(currency, digits);
	}
	return digits;
}

/** `1250, 2` → `12.50`, as exact text. */
function decimalText(amount: number, digits: number, point = '.'): string {
	const text = String(Math.abs(amount));
	const sign = amount < 0 ? '-' : '';
	if (digits === 0) return sign + text;
	const padded = text.padStart(digits + 1, '0');
	return `${sign}${padded.slice(0, -digits)}${point}${padded.slice(-digits)}`;
}

/**
 * An amount as a person reads it in `locale`: `€12.50`, `12,50 €`, `¥1,500`. The currency decides the digits
 * (JPY 0, USD 2, KWD 3). A value that isn't money, or a locale or currency Intl refuses, comes out as plain
 * `12.50 EUR` rather than an error.
 */
export function formatMoney(value: Money, locale = 'en'): string {
	const digits = currencyDigits(value.currency);
	const plain = `${decimalText(value.amount, digits)} ${value.currency}`;
	if (!isMoney(value)) return plain;
	try {
		// the text is exact, which a number of the same value would not always be
		return new Intl.NumberFormat(locale, { style: 'currency', currency: value.currency }).format(
			decimalText(value.amount, digits) as `${number}`,
		);
	} catch {
		return plain;
	}
}

/** The amount as typed into an input: no currency, no thousands separators, `,` for the decimal point where the locale uses it. */
export function formatMoneyInput(amount: number, currency: string, locale = 'en'): string {
	return decimalText(amount, currencyDigits(currency), separators(locale).decimal === ',' ? ',' : '.');
}

type Separators = { decimal: string; group: string; numerals: Map<string, string> };
const separatorsCache = new Map<string, Separators>();

/** The ranges of Arabic-Indic and Persian digits, read whatever the locale. */
const arabicDigits = (map: Map<string, string>) => {
	for (let i = 0; i < 10; i++) {
		map.set(String.fromCharCode(0x660 + i), String(i));
		map.set(String.fromCharCode(0x6f0 + i), String(i));
	}
};

function separators(locale: string): Separators {
	let found = separatorsCache.get(locale);
	if (found) return found;
	const numerals = new Map<string, string>();
	arabicDigits(numerals);
	let decimal = '.';
	let group = ',';
	try {
		const format = new Intl.NumberFormat(locale);
		const parts = format.formatToParts(1234567.8);
		decimal = parts.find((p) => p.type === 'decimal')?.value ?? decimal;
		group = parts.find((p) => p.type === 'group')?.value ?? group;
		const plain = new Intl.NumberFormat(locale, { useGrouping: false });
		for (let i = 0; i < 10; i++) numerals.set(plain.format(i), String(i));
	} catch {
		// a locale Intl refuses reads like English
	}
	// Arabic's own separators are read as the usual ones
	const usual = (text: string) => (text === '\u066b' ? '.' : text === '\u066c' ? ',' : text);
	found = { decimal: usual(decimal), group: usual(group), numerals };
	if (separatorsCache.size >= 50) separatorsCache.clear();
	separatorsCache.set(locale, found);
	return found;
}

const spaces = /[\s\u00a0\u202f\u2009]/g;
// direction marks that a right-to-left locale puts around numbers
const marks = /[\u200e\u200f\u061c]/g;

/**
 * What a person typed as an amount of `currency`, as a whole number of its smallest unit: `12.50` USD is 1250,
 * `1,500` JPY is 1500. Digits, the decimal separator and the thousands separator of `locale` are read (and `.`
 * as the decimal point where the locale's is `,`); digits of other scripts too. It is `null` for an empty text,
 * and for one that isn't an amount: letters, two decimal points, thousands groups that aren't groups of three,
 * more decimals than the currency has, or a number too big for a safe integer. It never rounds.
 */
export function parseMoneyInput(text: string, currency: string, locale = 'en'): number | null {
	if (typeof text !== 'string' || text.length > 40) return null;
	const { decimal, group, numerals } = separators(locale);
	let rest = [...text.replace(marks, '').replace(spaces, '')].map((ch) => numerals.get(ch) ?? ch).join('');
	rest = rest
		.replace(/\u066b/g, '.')
		.replace(/\u066c/g, ',')
		.replace(/\u2212/g, '-');
	if (!rest) return null;
	let negative = false;
	if (rest[0] === '-' || rest[0] === '+') {
		negative = rest[0] === '-';
		rest = rest.slice(1);
	}
	// a thousands separator that is a space was removed with the other spaces
	const groupChar = /\s/.test(group) ? '' : group;
	const points = new Set([decimal]);
	if (decimal === ',' && groupChar !== '.') points.add('.');
	let whole = rest;
	let fraction = '';
	const at = [...rest].flatMap((ch, i) => (points.has(ch) ? [i] : []));
	if (at.length > 1) return null;
	if (at.length === 1) {
		whole = rest.slice(0, at[0]);
		fraction = rest.slice(at[0] + 1);
	}
	if (groupChar && whole.includes(groupChar)) {
		// 1,234 and 12,345,678, never 12,50 or 1,2345
		const escaped = groupChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		if (!new RegExp(`^\\d{1,3}(?:${escaped}\\d{3})+$`).test(whole)) return null;
		whole = whole.replaceAll(groupChar, '');
	}
	if (!/^\d*$/.test(whole) || !/^\d*$/.test(fraction) || (!whole && !fraction)) return null;
	const digits = currencyDigits(currency);
	if (fraction.length > digits) return null;
	const amount = Number(`${whole || '0'}${fraction.padEnd(digits, '0')}`);
	if (!Number.isSafeInteger(amount)) return null;
	return negative && amount !== 0 ? -amount : amount;
}
