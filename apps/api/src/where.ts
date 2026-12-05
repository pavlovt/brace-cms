import type { SQLInputValue } from 'node:sqlite';
import type { Collection, Field, Issues } from '@brace-cms/schema';

/** The operators of `?where[field][op]=value`. */
export const operators = ['eq', 'ne', 'in', 'nin', 'lt', 'lte', 'gt', 'gte', 'contains', 'exists'] as const;
export type Operator = (typeof operators)[number];

/** How a field's value is compared. `id` is one reference, `ids` several, `other` can't be compared. */
export type FilterKind = 'text' | 'select' | 'number' | 'date' | 'datetime' | 'boolean' | 'id' | 'ids' | 'other';

/** One checked condition. */
export type Filter = { field: string; kind: FilterKind; op: Operator; value: string | number | boolean | (string | number)[] };

const maxValues = 100;

const equality: Operator[] = ['eq', 'ne', 'in', 'nin', 'exists'];
const ordered: Operator[] = ['eq', 'ne', 'in', 'nin', 'lt', 'lte', 'gt', 'gte', 'exists'];
export const kindOps: Record<FilterKind, Operator[]> = {
	text: ['eq', 'ne', 'in', 'nin', 'contains', 'exists'],
	select: equality,
	number: ordered,
	date: ordered,
	datetime: ordered,
	boolean: ['eq', 'ne', 'exists'],
	id: equality,
	ids: ['contains', 'in', 'nin', 'exists'],
	other: ['exists'],
};

/** The keys every entry has. */
const systemKinds: Record<string, FilterKind> = { id: 'id', createdAt: 'datetime', updatedAt: 'datetime', publishedAt: 'datetime' };

export function kindOf(field: Field): FilterKind {
	switch (field.type) {
		case 'text':
		case 'textarea':
		case 'slug':
		case 'email':
		case 'url':
		case 'color':
			return 'text';
		case 'select':
		case 'number':
		case 'date':
		case 'datetime':
		case 'boolean':
			return field.type;
		case 'tags':
			return 'ids';
		case 'relation':
		case 'upload':
			return field.many ? 'ids' : 'id';
		default:
			return 'other';
	}
}

/** A query value as it is stored, or the message saying what it must be. */
function convert(kind: FilterKind, field: Field | undefined, raw: string): { value: string | number | boolean } | { message: string } {
	if (kind === 'number') {
		const value = Number(raw);
		return raw.trim() && Number.isFinite(value) ? { value } : { message: 'Must be a number' };
	}
	if (kind === 'boolean') {
		return raw === 'true' || raw === 'false' ? { value: raw === 'true' } : { message: 'Must be true or false' };
	}
	if (kind === 'date') {
		const valid = /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) && new Date(raw).toISOString().startsWith(raw);
		return valid ? { value: raw } : { message: 'Must be a date (YYYY-MM-DD)' };
	}
	if (kind === 'datetime') {
		// times are stored as toISOString() writes them, so they compare as text
		const valid = /^\d{4}-\d{2}-\d{2}(T.+)?$/.test(raw) && !Number.isNaN(Date.parse(raw));
		return valid ? { value: new Date(raw).toISOString() } : { message: 'Must be an ISO 8601 date and time' };
	}
	if (kind === 'select' && field?.type === 'select') {
		const options = field.options.map((option) => option.value);
		return options.includes(raw) ? { value: raw } : { message: `Must be one of: ${options.join(', ')}` };
	}
	return { value: raw };
}

/**
 * Reads the `where[field][op]=value` keys of a query. Only top-level fields and the keys every
 * entry has can be filtered on, and no field with a read rule: a rule depends on the entry, so
 * matching on such a field would give its value away. Issues are keyed by the query key.
 */
export function parseWhere(collection: Collection, query: Record<string, string>): { filters: Filter[]; issues: Issues } {
	const filters: Filter[] = [];
	const issues: Issues = {};
	for (const [key, raw] of Object.entries(query)) {
		if (key !== 'where' && !key.startsWith('where[')) continue;
		const fail = (message: string) => void (issues[key] = [message]);
		const match = key.match(/^where\[([^\][]+)\]\[([^\][]+)\]$/);
		if (!match) {
			fail('Use where[field][operator]=value');
			continue;
		}
		const [, name, op] = match;
		const field = collection.fields.find((f) => f.name === name);
		const kind = field ? kindOf(field) : Object.hasOwn(systemKinds, name) ? systemKinds[name] : null;
		if (!kind) fail(`Unknown field "${name}"`);
		else if (field?.access?.read) fail("Can't be filtered on, because the field has read rules");
		else if (!kindOps[kind].includes(op as Operator)) fail(`Unknown operator "${op}"; use ${kindOps[kind].join(', ')}`);
		else if (op === 'exists') {
			if (raw === 'true' || raw === 'false') filters.push({ field: name, kind, op, value: raw === 'true' });
			else fail('Must be true or false');
		} else if (op === 'contains' && !raw) fail('Must not be empty');
		else {
			const list = op === 'in' || op === 'nin';
			const parts = list ? raw.split(',') : [raw];
			if (parts.length > maxValues) {
				fail(`At most ${maxValues} values`);
				continue;
			}
			const converted = parts.map((part) => convert(kind, field, part));
			const wrong = converted.find((result) => 'message' in result);
			if (wrong && 'message' in wrong) fail(wrong.message);
			else {
				const values = converted.map((result) => (result as { value: string | number }).value);
				filters.push({ field: name, kind, op: op as Operator, value: list ? values : values[0] });
			}
		}
	}
	return { filters, issues };
}

const comparisons = { eq: '=', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;

/**
 * The conditions as SQL. `expr` gives a field's value as SQL without parameters; every value from
 * the request is a parameter.
 */
export function filterSql(filters: Filter[], expr: (field: string) => string): { where: string[]; params: SQLInputValue[] } {
	const where: string[] = [];
	const params: SQLInputValue[] = [];
	for (const { field, kind, op, value } of filters) {
		const e = expr(field);
		if (op === 'exists') {
			// null, an empty text and an empty list all count as no value
			where.push(`coalesce(${e}, '') ${value ? 'NOT IN' : 'IN'} ('', '[]')`);
			continue;
		}
		const values = (Array.isArray(value) ? value : [value]).map((v) => (typeof v === 'boolean' ? Number(v) : v));
		const marks = values.map(() => '?').join(', ');
		if (kind === 'ids') {
			// json_valid keeps a stored value that isn't a list from failing the query
			const found = `EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(${e}) THEN ${e} END) WHERE value IN (${marks}))`;
			where.push(op === 'nin' ? `NOT ${found}` : found);
		} else if (op === 'contains') {
			where.push(`${e} LIKE ? ESCAPE '\\'`);
			params.push(`%${String(values[0]).replace(/[\\%_]/g, '\\$&')}%`);
			continue;
		} else if (op === 'ne') where.push(`${e} IS NOT ?`);
		else if (op === 'in') where.push(`${e} IN (${marks})`);
		// an entry without a value is none of them either
		else if (op === 'nin') where.push(`coalesce(${e} NOT IN (${marks}), 1)`);
		else where.push(`${e} ${comparisons[op]} ?`);
		params.push(...values);
	}
	return { where, params };
}
