import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { filterSql, moneyPart, parseWhere } from './where.ts';

const config = defineConfig({
	collections: [
		{ slug: 'tags', fields: [{ name: 'name', type: 'text' }] },
		{
			slug: 'items',
			fields: [
				{ name: 'name', type: 'text' },
				{
					name: 'kind',
					type: 'select',
					options: [
						{ value: 'a', label: 'A' },
						{ value: 'b', label: 'B' },
					],
				},
				{ name: 'count', type: 'number' },
				{ name: 'day', type: 'date' },
				{ name: 'at', type: 'datetime' },
				{ name: 'flag', type: 'boolean' },
				{ name: 'tag', type: 'relation', to: 'tags' },
				{ name: 'tags', type: 'relation', to: 'tags', many: true },
				{ name: 'body', type: 'richText' },
				{ name: 'secret', type: 'text', access: { read: () => true } },
				{ name: 'cost', type: 'money' },
				{ name: 'hidden', type: 'money', access: { read: () => true } },
			],
		},
	],
});
const items = config.collections[1];
const parse = (query: Record<string, string>) => parseWhere(items, query);
const filterValue = (key: string, raw: string) => parse({ [key]: raw }).filters[0]?.value;

describe('where', () => {
	it('converts values to the way they are stored', () => {
		expect(filterValue('where[count][gt]', '5')).toBe(5);
		expect(filterValue('where[day][lt]', '2026-01-31')).toBe('2026-01-31');
		expect(filterValue('where[at][gte]', '2026-01-01')).toBe('2026-01-01T00:00:00.000Z');
		expect(filterValue('where[createdAt][lt]', '2026-01-01T12:00:00+02:00')).toBe('2026-01-01T10:00:00.000Z');
		expect(filterValue('where[flag][eq]', 'false')).toBe(false);
		expect(filterValue('where[kind][in]', 'a,b')).toEqual(['a', 'b']);
		expect(filterValue('where[body][exists]', 'true')).toBe(true);
	});

	it('names every key it can’t use', () => {
		const wrong: Record<string, [string, string]> = {
			where: ['x', 'Use where[field][operator]=value'],
			'where[name]': ['x', 'Use where[field][operator]=value'],
			'where[name][eq][y]': ['x', 'Use where[field][operator]=value'],
			'where[nope][eq]': ['x', 'Unknown field "nope"'],
			'where[__proto__][eq]': ['x', 'Unknown field "__proto__"'],
			'where[constructor][eq]': ['x', 'Unknown field "constructor"'],
			'where[secret][eq]': ['x', "Can't be filtered on, because the field has read rules"],
			'where[flag][lt]': ['true', 'Unknown operator "lt"; use eq, ne, exists'],
			'where[kind][eq]': ['c', 'Must be one of: a, b'],
			'where[count][eq]': [' ', 'Must be a number'],
			'where[day][eq]': ['2026-02-30', 'Must be a date (YYYY-MM-DD)'],
			'where[at][eq]': ['yesterday', 'Must be an ISO 8601 date and time'],
			'where[flag][eq]': ['1', 'Must be true or false'],
			'where[tag][exists]': ['yes', 'Must be true or false'],
			'where[name][contains]': ['', 'Must not be empty'],
			'where[name][in]': [Array(101).fill('x').join(','), 'At most 100 values'],
		};
		for (const [key, [raw, message]] of Object.entries(wrong)) {
			expect(parse({ [key]: raw }), key).toEqual({ filters: [], issues: { [key]: [message] } });
		}
		expect(parse({ limit: '2', whereabouts: 'x' })).toEqual({ filters: [], issues: {} });
	});

	it('filters on the amount and the currency of a money field', () => {
		expect(filterValue('where[cost.amount][gte]', '1250')).toBe(1250);
		expect(filterValue('where[cost.amount][in]', '1,2')).toEqual([1, 2]);
		expect(filterValue('where[cost.currency][eq]', 'eur')).toBe('EUR');
		expect(filterValue('where[cost.currency][in]', 'eur,usd')).toEqual(['EUR', 'USD']);
		expect(filterValue('where[cost][exists]', 'true')).toBe(true);
		const { filters } = parse({ 'where[cost.amount][lt]': '5' });
		expect(filters).toEqual([{ field: 'cost.amount', kind: 'number', op: 'lt', value: 5 }]);
		expect(filterSql(filters, (name) => `json_extract(data, '$.${name}')`)).toEqual({
			where: ["json_extract(data, '$.cost.amount') < ?"],
			params: [5],
		});
	});

	it('refuses what is not a part of a money field, and the parts of a field that has read rules', () => {
		const wrong: Record<string, [string, string]> = {
			'where[cost.amount][eq]': ['12.5', 'Must be a whole number of the smallest currency unit, such as cents'],
			'where[cost.amount][gt]': ['1e3', 'Must be a whole number of the smallest currency unit, such as cents'],
			'where[cost.amount][contains]': [
				'1',
				'Unknown operator "contains"; use eq, ne, in, nin, lt, lte, gt, gte, exists',
			],
			'where[cost.currency][lt]': ['EUR', 'Unknown operator "lt"; use eq, ne, in, nin, contains, exists'],
			'where[cost][eq]': ['1', 'Unknown operator "eq"; use exists'],
			'where[cost.nope][eq]': ['1', 'Unknown field "cost.nope"'],
			'where[name.amount][eq]': ['1', 'Unknown field "name.amount"'],
			'where[cost.constructor][eq]': ['1', 'Unknown field "cost.constructor"'],
			'where[cost.__proto__][eq]': ['1', 'Unknown field "cost.__proto__"'],
			'where[constructor.amount][eq]': ['1', 'Unknown field "constructor.amount"'],
			'where[__proto__.amount][eq]': ['1', 'Unknown field "__proto__.amount"'],
			'where[hidden.amount][eq]': ['1', "Can't be filtered on, because the field has read rules"],
			'where[hidden.currency][eq]': ['EUR', "Can't be filtered on, because the field has read rules"],
		};
		for (const [key, [raw, message]] of Object.entries(wrong)) {
			expect(parse({ [key]: raw }), key).toEqual({ filters: [], issues: { [key]: [message] } });
		}
	});

	it('finds the part of a money field by a name that no request can bend', () => {
		expect(moneyPart(items, 'cost.amount')).toMatchObject({ part: 'amount', field: { name: 'cost' } });
		expect(moneyPart(items, 'cost.currency')?.part).toBe('currency');
		for (const name of [
			'cost',
			'cost.',
			'.amount',
			'cost.toString',
			'cost.__proto__',
			'constructor',
			'__proto__.amount',
			'name.amount',
			'cost.amount.x',
		]) {
			expect(moneyPart(items, name), name).toBeUndefined();
		}
	});

	it('keeps values out of the SQL text', () => {
		const attack = "x' OR 1=1 --";
		const { filters } = parse({
			'where[name][ne]': attack,
			'where[count][nin]': '1,2',
			'where[tags][contains]': attack,
			'where[tag][exists]': 'false',
		});
		const { where, params } = filterSql(filters, (name) => name);
		expect(where).toEqual([
			'name IS NOT ?',
			'coalesce(count NOT IN (?, ?), 1)',
			'EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(tags) THEN tags END) WHERE value IN (?))',
			"coalesce(tag, '') IN ('', '[]')",
		]);
		expect(params).toEqual([attack, 1, 2, attack]);
	});
});
