import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { filterSql, parseWhere } from './where.ts';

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
