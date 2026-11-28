import type { Collection, Field } from '@brace-cms/schema';

/** The field shown as an entry's title. */
export function titleField(collection: Collection): string | undefined {
	return collection.useAsTitle ?? collection.fields.find((f) => f.type === 'text')?.name;
}

export function entryTitle(collection: Collection, doc: Record<string, unknown>, fallback: string): string {
	const name = titleField(collection);
	const value = name ? doc[name] : undefined;
	return typeof value === 'string' && value !== '' ? value : fallback;
}

/** The fields shown as list columns after the title: short values only. */
export function listColumns(collection: Collection): Field[] {
	const title = titleField(collection);
	return collection.fields
		.filter((f) => f.name !== title && f.type !== 'textarea' && f.type !== 'json' && !(f.type === 'relation' && f.many))
		.slice(0, 3);
}

/** A field's value as plain text for a table cell. */
export function cellText(field: Field, value: unknown, relationTitle?: string): string {
	if (value == null || value === '') return '—';
	switch (field.type) {
		case 'boolean':
			return value ? '✓' : '—';
		case 'select':
			return field.options.find((o) => o.value === value)?.label ?? String(value);
		case 'relation':
			return relationTitle ?? String(value);
		case 'datetime':
			// the same text on the server and in the browser, whatever their time zones
			return String(value).slice(0, 16).replace('T', ' ') + ' UTC';
		default:
			return String(value);
	}
}
