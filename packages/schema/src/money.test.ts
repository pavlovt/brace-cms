import { describe, expect, it } from 'vitest';
import {
	currencyDigits,
	defineConfig,
	detailsOf,
	formatMoney,
	formatMoneyInput,
	isMoney,
	parseMoneyInput,
	validate,
	type Collection,
	type Field,
} from './index.ts';

/** Text from Intl with its no-break spaces and direction marks as plain spaces, so a test reads like the text. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200e\u200f\u061c]/g, '');

const shop = (price: Partial<Field> = {}, extra: Field[] = []): Collection =>
	({
		slug: 'products',
		fields: [{ name: 'title', type: 'text' }, { name: 'price', type: 'money', ...price }, ...extra],
	}) as Collection;
const issuesOf = (collection: Collection, doc: Record<string, unknown>) => {
	const result = validate(collection, doc);
	return result.ok ? {} : result.issues;
};

describe('the money field', () => {
	it('keeps an amount and a currency as they are', () => {
		expect(validate(shop(), { price: { amount: 1250, currency: 'EUR' } })).toEqual({
			ok: true,
			data: { price: { amount: 1250, currency: 'EUR' } },
		});
		expect(validate(shop(), { price: { amount: 0, currency: 'JPY' } }).ok).toBe(true);
		expect(validate(shop(), { price: { amount: -5, currency: 'USD' } }).ok).toBe(true);
		expect(validate(shop(), { price: { amount: Number.MAX_SAFE_INTEGER, currency: 'USD' } }).ok).toBe(true);
		// optional unless required
		expect(validate(shop(), {}).ok).toBe(true);
		expect(validate(shop(), { price: null }).ok).toBe(true);
		expect(issuesOf(shop({ required: true }), {})).toEqual({ price: ['Required'] });
		expect(issuesOf(shop({ required: true }), { price: null })).toEqual({ price: ['Required'] });
	});

	it('refuses decimals, text, NaN and anything that is not a whole number', () => {
		const bad = (amount: unknown) => issuesOf(shop(), { price: { amount, currency: 'EUR' } });
		for (const amount of [
			12.5,
			0.1,
			'1250',
			'12.50',
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.MAX_SAFE_INTEGER + 2,
			1e21,
			null,
			true,
			[],
			{},
		]) {
			expect(Object.keys(bad(amount)), String(amount)).toEqual(['price.amount']);
		}
		expect(bad(undefined)).toEqual({ 'price.amount': ['Required'] });
		expect(bad(12.5)['price.amount']).toEqual([
			'Must be a whole number of the currency’s smallest unit, such as cents',
		]);
	});

	it('refuses a currency that is not three capital letters', () => {
		const bad = (currency: unknown) => issuesOf(shop(), { price: { amount: 100, currency } });
		for (const currency of [
			'eur',
			'EU',
			'EURO',
			'E1R',
			'€',
			'',
			' EUR',
			'EUR ',
			'ЕUR',
			'EUR\n',
			1,
			null,
			['EUR'],
			{},
		]) {
			expect(Object.keys(bad(currency)), String(currency)).toEqual(['price.currency']);
		}
		expect(validate(shop(), { price: { amount: 100, currency: 'XXX' } }).ok).toBe(true);
		expect(bad(undefined)).toEqual({ 'price.currency': ['Required'] });
	});

	it('refuses a value that is not exactly an amount and a currency', () => {
		expect(issuesOf(shop(), { price: 12.5 })).toEqual({ price: ['Must be an object'] });
		expect(issuesOf(shop(), { price: '12.50 EUR' })).toEqual({ price: ['Must be an object'] });
		expect(validate(shop(), { price: [] }).ok).toBe(false);
		expect(issuesOf(shop(), { price: { amount: 1, currency: 'EUR', tax: 2 } })).toEqual({
			'price.tax': ['Unknown field'],
		});
		// keys that JSON can carry and that an object would take for its own
		for (const key of ['__proto__', 'constructor', 'toString']) {
			const hostile = JSON.parse(`{"amount":1,"currency":"EUR","${key}":{"amount":2}}`);
			expect(Object.keys(issuesOf(shop(), { price: hostile })), key).toEqual([`price.${key}`]);
		}
		const result = validate(shop(), { price: { amount: 1, currency: 'EUR' } });
		expect(result.ok && Object.getPrototypeOf(result.data.price)).toBe(Object.prototype);
	});

	it('checks min and max, as money', () => {
		const limited = shop({ min: 100, max: 10000 });
		expect(validate(limited, { price: { amount: 100, currency: 'EUR' } }).ok).toBe(true);
		expect(validate(limited, { price: { amount: 10000, currency: 'EUR' } }).ok).toBe(true);
		expect(issuesOf(limited, { price: { amount: 99, currency: 'EUR' } })).toEqual({
			'price.amount': ['Must be at least €1.00'],
		});
		expect(issuesOf(limited, { price: { amount: 10001, currency: 'JPY' } })).toEqual({
			'price.amount': ['Must be at most ¥10,000'],
		});
		const result = validate(limited, { price: { amount: 5, currency: 'KWD' } });
		expect(!result.ok && detailsOf(result.issues)).toEqual({
			'price.amount': [{ code: 'money_min', min: 100, currency: 'KWD' }],
		});
		// a negative price is allowed when min says so
		expect(validate(shop({ min: -500 }), { price: { amount: -500, currency: 'EUR' } }).ok).toBe(true);
	});

	it('takes only the fixed currency when it has one', () => {
		const euro = shop({ currency: 'EUR' });
		expect(validate(euro, { price: { amount: 100, currency: 'EUR' } }).ok).toBe(true);
		expect(issuesOf(euro, { price: { amount: 100, currency: 'USD' } })).toEqual({ 'price.currency': ['Must be EUR'] });
		expect(issuesOf(euro, { price: { amount: 100 } })).toEqual({ 'price.currency': ['Required'] });
		const result = validate(euro, { price: { amount: 100, currency: 'USD' } });
		expect(!result.ok && detailsOf(result.issues)).toEqual({
			'price.currency': [{ code: 'wrong_currency', currency: 'EUR' }],
		});
	});

	it('gives every message a code', () => {
		const code = (doc: unknown, c = shop({ min: 1 })) => {
			const result = validate(c, doc);
			return result.ok ? undefined : Object.values(detailsOf(result.issues) ?? {})[0]?.[0]?.code;
		};
		expect(code({ price: { amount: 1.5, currency: 'EUR' } })).toBe('not_money_amount');
		expect(code({ price: { amount: 1, currency: 'eur' } })).toBe('invalid_currency');
		expect(code({ price: { amount: 0, currency: 'EUR' } })).toBe('money_min');
		expect(code({ price: { amount: 1, currency: 'EUR', x: 1 } })).toBe('unknown_field');
	});

	it('works inside groups, arrays and blocks, and in a partial update', () => {
		const nested: Collection = {
			slug: 'offers',
			fields: [
				{ name: 'tiers', type: 'array', fields: [{ name: 'cost', type: 'money', currency: 'EUR' }] },
				{ name: 'box', type: 'group', fields: [{ name: 'fee', type: 'money' }] },
			],
		};
		expect(
			validate(nested, {
				tiers: [{ cost: { amount: 5, currency: 'EUR' } }],
				box: { fee: { amount: 1, currency: 'USD' } },
			}).ok,
		).toBe(true);
		expect(Object.keys(issuesOf(nested, { tiers: [{ cost: { amount: 5, currency: 'USD' } }] }))).toEqual([
			'tiers.0.cost.currency',
		]);
		expect(validate(shop(), { price: { amount: 5, currency: 'EUR' } }, { partial: true }).ok).toBe(true);
		expect(validate(shop(), { price: { amount: 5.5, currency: 'EUR' } }, { partial: true }).ok).toBe(false);
	});

	it('is checked by defineConfig', () => {
		const define = (price: object, extra: object = {}) =>
			defineConfig({
				collections: [{ slug: 'p', fields: [{ name: 'price', type: 'money', ...price } as Field] }],
				...extra,
			});
		expect(() => define({})).not.toThrow();
		expect(() => define({ currency: 'EUR', min: 0, max: 100000 })).not.toThrow();
		expect(() => define({ currency: 'eur' })).toThrow(/currency must be a code of three capital letters/);
		expect(() => define({ currency: 'EURO' })).toThrow(/currency must be/);
		expect(() => define({ min: 1.5 })).toThrow(/min must be a whole number/);
		expect(() => define({ max: Number.NaN })).toThrow(/max must be a whole number/);
		expect(() => define({ min: 10, max: 5 })).toThrow(/min is above max/);
		expect(() => define({ unique: true })).toThrow(/can't be unique/);
		expect(() => define({ index: true })).toThrow(/can't be indexed/);
		expect(() => define({ localized: true }, { localization: { locales: ['en', 'bg'] } })).toThrow(
			/can't be localized/,
		);
		expect(() => define({ localized: true })).toThrow(/can't be localized/);
	});

	it('is refused in a form', () => {
		const form = (field: Field) =>
			defineConfig({ collections: [], forms: [{ slug: 'order', fields: [{ name: 'note', type: 'text' }, field] }] });
		expect(() => form({ name: 'price', type: 'money' })).toThrow(/a form can't have a money field/);
		expect(() => form({ name: 'g', type: 'group', fields: [{ name: 'price', type: 'money' }] })).toThrow(
			/a form can't have a money field/,
		);
	});
});

describe('isMoney', () => {
	it('knows exactly a money value', () => {
		expect(isMoney({ amount: 1, currency: 'EUR' })).toBe(true);
		for (const value of [
			null,
			1,
			'x',
			[],
			{ amount: 1 },
			{ amount: 1.5, currency: 'EUR' },
			{ amount: 1, currency: 'eur' },
			{ amount: 1, currency: 'EUR', x: 1 },
		]) {
			expect(isMoney(value), JSON.stringify(value)).toBe(false);
		}
	});
});

describe('currencyDigits', () => {
	it('takes the digits from Intl', () => {
		expect([
			currencyDigits('USD'),
			currencyDigits('EUR'),
			currencyDigits('JPY'),
			currencyDigits('KWD'),
			currencyDigits('BHD'),
		]).toEqual([2, 2, 0, 3, 3]);
		expect(currencyDigits('nonsense')).toBe(2);
	});
});

describe('formatMoney', () => {
	it('uses the digits of the currency', () => {
		expect(plain(formatMoney({ amount: 1250, currency: 'USD' }))).toBe('$12.50');
		expect(plain(formatMoney({ amount: 1500, currency: 'JPY' }))).toBe('¥1,500');
		expect(plain(formatMoney({ amount: 12500, currency: 'KWD' }))).toBe('KWD 12.500');
		expect(plain(formatMoney({ amount: 5, currency: 'EUR' }))).toBe('€0.05');
		expect(plain(formatMoney({ amount: -5, currency: 'EUR' }))).toBe('-€0.05');
		expect(plain(formatMoney({ amount: 0, currency: 'EUR' }))).toBe('€0.00');
	});

	it('follows the locale', () => {
		expect(plain(formatMoney({ amount: 123456789, currency: 'EUR' }, 'en'))).toBe('€1,234,567.89');
		expect(plain(formatMoney({ amount: 123456789, currency: 'EUR' }, 'bg'))).toBe('1 234 567,89 €');
		expect(plain(formatMoney({ amount: 123456789, currency: 'EUR' }, 'de'))).toBe('1.234.567,89 €');
		expect(plain(formatMoney({ amount: 1250, currency: 'EUR' }, 'ar'))).toBe('12.50 €');
		expect(plain(formatMoney({ amount: 1250, currency: 'EUR' }, 'ar-EG'))).toBe('١٢٫٥٠ €');
	});

	it('is exact for the largest amounts, which a float would round', () => {
		expect(plain(formatMoney({ amount: Number.MAX_SAFE_INTEGER, currency: 'USD' }))).toBe('$90,071,992,547,409.91');
		expect(plain(formatMoney({ amount: Number.MAX_SAFE_INTEGER, currency: 'JPY' }))).toBe('¥9,007,199,254,740,991');
	});

	it('does not throw for a locale or currency Intl refuses', () => {
		expect(formatMoney({ amount: 1250, currency: 'EUR' }, 'not a locale')).toBe('12.50 EUR');
		expect(formatMoney({ amount: 1250, currency: '€' })).toBe('12.50 €');
	});
});

describe('parseMoneyInput and formatMoneyInput', () => {
	const parse = (text: string, currency = 'USD', locale = 'en') => parseMoneyInput(text, currency, locale);

	it('reads an amount into the smallest unit without float arithmetic', () => {
		expect(parse('12.50')).toBe(1250);
		expect(parse('12.5')).toBe(1250);
		expect(parse('12')).toBe(1200);
		expect(parse('0.07')).toBe(7);
		expect(parse('.5')).toBe(50);
		expect(parse('12.')).toBe(1200);
		expect(parse(' 1 234.56 ')).toBe(123456);
		expect(parse('1,234.56')).toBe(123456);
		expect(parse('-0.05')).toBe(-5);
		expect(parse('+3')).toBe(300);
		expect(parse('-0')).toBe(0);
		// 19.99 * 100 and 1.005 * 100 are 1998.9999999999998 and 100.49999999999999 as floats
		expect(parse('19.99')).toBe(1999);
		expect(parse('1.15')).toBe(115);
		expect(parse('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
	});

	it('uses the fraction digits of the currency', () => {
		expect(parse('1500', 'JPY')).toBe(1500);
		expect(parse('1,500', 'JPY')).toBe(1500);
		expect(parse('15.5', 'JPY')).toBeNull();
		expect(parse('12.500', 'KWD')).toBe(12500);
		expect(parse('12.5', 'KWD')).toBe(12500);
		expect(parse('12.5001', 'KWD')).toBeNull();
		expect(parse('12.345', 'USD')).toBeNull();
	});

	it('refuses what is not an amount, and never rounds', () => {
		for (const text of [
			'',
			' ',
			'abc',
			'1e3',
			'12.3.4',
			'1..2',
			'--1',
			'1-',
			'12,50',
			'1,2345',
			'1,23',
			'12.50.',
			'$12',
			'12 EUR',
			'0x10',
			'Infinity',
			'NaN',
			'٫',
			'.',
			'-',
			'90071992547409.92',
			'9'.repeat(30),
			'1'.repeat(41),
			'１２',
		]) {
			expect(parse(text), JSON.stringify(text)).toBeNull();
		}
		expect(parseMoneyInput(12 as unknown as string, 'USD')).toBeNull();
	});

	it('reads the separators of the locale', () => {
		expect(parse('12,50', 'EUR', 'bg')).toBe(1250);
		expect(parse('12.50', 'EUR', 'bg')).toBe(1250);
		expect(parse('1\u00a0234,5', 'EUR', 'bg')).toBe(123450);
		expect(parse('1.234,50', 'EUR', 'de')).toBe(123450);
		// in German a dot is a thousands separator: 12.345 is 12345, and 12.50 is no amount
		expect(parse('12.345', 'EUR', 'de')).toBe(1234500);
		expect(parse('12.50', 'EUR', 'de')).toBeNull();
		expect(parse('٣٫٥٠', 'EUR', 'ar-EG')).toBe(350);
		expect(parse('١٢.٥٠', 'EUR', 'ar')).toBe(1250);
		expect(parse('\u200f12.50', 'EUR', 'ar')).toBe(1250);
		expect(parse('12.50', 'EUR', 'not a locale')).toBe(1250);
	});

	it('writes an amount to edit', () => {
		expect(formatMoneyInput(1250, 'USD')).toBe('12.50');
		expect(formatMoneyInput(5, 'USD')).toBe('0.05');
		expect(formatMoneyInput(-5, 'USD')).toBe('-0.05');
		expect(formatMoneyInput(1500, 'JPY')).toBe('1500');
		expect(formatMoneyInput(12500, 'KWD')).toBe('12.500');
		expect(formatMoneyInput(123456, 'EUR', 'bg')).toBe('1234,56');
		expect(formatMoneyInput(123456, 'EUR', 'ar')).toBe('1234.56');
		expect(formatMoneyInput(Number.MAX_SAFE_INTEGER, 'USD')).toBe('90071992547409.91');
	});

	it('round-trips every amount in a sweep, in each locale and currency', () => {
		const amounts = [
			0, 1, 5, 9, 10, 99, 100, 101, 999, 1000, 12345, 99999, 100000, 123456789, 9007199254740991, -1, -100, -123456789,
		];
		for (const locale of ['en', 'bg', 'ar', 'de', 'fr', 'ar-EG']) {
			for (const currency of ['USD', 'JPY', 'KWD', 'EUR']) {
				for (const amount of amounts) {
					const text = formatMoneyInput(amount, currency, locale);
					expect(parseMoneyInput(text, currency, locale), `${amount} ${currency} ${locale}: ${text}`).toBe(amount);
				}
			}
		}
		for (let amount = 0; amount < 5000; amount++) {
			expect(parseMoneyInput(formatMoneyInput(amount, 'USD'), 'USD')).toBe(amount);
		}
	});
});
