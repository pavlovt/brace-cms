import type { DatabaseSync } from 'node:sqlite';
import { eachFieldDeep, rowFields, type Config, type Field } from '@brace-cms/schema';
import type { Row } from './db.ts';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Where a stored document points to one entry, as paths such as `author`, `credits.0.person` or,
 * for a localized field, `author.bg`.
 */
export function pathsTo(fields: Field[], doc: Record<string, unknown>, to: string, id: string): string[] {
	const found: string[] = [];
	const walk = (field: Field, value: unknown, path: string) => {
		if (field.type === 'relation') {
			if (field.to === to && (value === id || (Array.isArray(value) && value.includes(id)))) found.push(path);
		} else if (field.type === 'group') {
			if (isObject(value)) visit(field.fields, value, `${path}.`);
		} else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			value.forEach((row, i) => {
				if (!isObject(row)) return;
				const inside = rowFields(field, row);
				if (inside) visit(inside, row, `${path}.${i}.`);
			});
		}
	};
	const visit = (list: Field[], values: Record<string, unknown>, prefix: string) => {
		for (const field of list) {
			const value = values[field.name];
			const path = `${prefix}${field.name}`;
			if (!field.localized) walk(field, value, path);
			else if (isObject(value)) for (const [code, one] of Object.entries(value)) walk(field, one, `${path}.${code}`);
		}
	};
	visit(fields, doc, '');
	return found;
}

/** Every `[collection, id]` a stored document points to, in relation fields at any depth and in any locale. */
export function relationsIn(fields: Field[], doc: Record<string, unknown>): [string, string][] {
	const found: [string, string][] = [];
	const walk = (field: Field, value: unknown) => {
		if (field.type === 'relation') {
			for (const id of Array.isArray(value) ? value : [value]) if (typeof id === 'string') found.push([field.to, id]);
		} else if (field.type === 'group') {
			if (isObject(value)) visit(field.fields, value);
		} else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			for (const row of value) {
				if (!isObject(row)) continue;
				const inside = rowFields(field, row);
				if (inside) visit(inside, row);
			}
		}
	};
	const visit = (list: Field[], values: Record<string, unknown>) => {
		for (const field of list) {
			const value = values[field.name];
			if (!field.localized) walk(field, value);
			else if (isObject(value)) for (const one of Object.values(value)) walk(field, one);
		}
	};
	visit(fields, doc);
	return found;
}

export type Reference = { collection: string; row: Row; fields: string[] };

/** The entries that point to an entry, in their draft or their published copy. Versions don't count. */
export function createReferences(db: DatabaseSync, config: Config) {
	// the collections that can point to each collection
	const sources = new Map<string, Config['collections']>();
	for (const collection of config.collections) {
		const targets = new Set<string>();
		eachFieldDeep(collection.fields, (field) => {
			if (field.type === 'relation') targets.add(field.to);
		});
		for (const target of targets) sources.set(target, [...(sources.get(target) ?? []), collection]);
	}
	// instr only narrows the rows down; pathsTo says whether the id is in a relation field
	const holding = db.prepare(
		`SELECT * FROM entries WHERE collection = ? AND (instr(data, ?) > 0 OR instr(coalesce(published, ''), ?) > 0)
		 ORDER BY updated_at DESC, id`,
	);
	return {
		to(collection: string, id: string): Reference[] {
			const needle = JSON.stringify(id);
			return (sources.get(collection) ?? []).flatMap((source) =>
				(holding.all(source.slug, needle, needle) as unknown as Row[]).flatMap((row) => {
					// an entry that points to itself doesn't hold itself in place
					if (source.slug === collection && row.id === id) return [];
					const copies = [row.data, row.published].filter((copy): copy is string => copy !== null);
					const fields = [...new Set(copies.flatMap((copy) => pathsTo(source.fields, JSON.parse(copy), collection, id)))];
					return fields.length ? [{ collection: source.slug, row, fields }] : [];
				}),
			);
		},
	};
}
