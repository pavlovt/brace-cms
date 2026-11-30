import { rowFields, stageLabel, type Collection, type Field } from '@brace-cms/schema';

/** The field shown as an entry's title. */
export function titleField(collection: Collection): string | undefined {
	return collection.useAsTitle ?? collection.fields.find((f) => f.type === 'text')?.name;
}

export function entryTitle(collection: Collection, doc: Record<string, unknown>, fallback: string): string {
	const name = titleField(collection);
	const value = name ? doc[name] : undefined;
	return typeof value === 'string' && value !== '' ? value : fallback;
}

/** A workflow stage's label, by its name. */
export function stageText(collection: Collection, name: unknown): string {
	const stage = collection.workflow?.stages.find((s) => s.name === name);
	return stage ? stageLabel(stage) : String(name ?? '');
}

/** The fields shown as list columns after the title: short values only. */
export function listColumns(collection: Collection): Field[] {
	const title = titleField(collection);
	return collection.fields
		.filter(
			(f) =>
				f.name !== title &&
				!['textarea', 'richText', 'json', 'group', 'array', 'blocks', 'upload'].includes(f.type) &&
				!(f.type === 'relation' && f.many),
		)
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

/**
 * A value ready to edit: groups become objects and arrays lists, all the way down, so every
 * input has something to bind to. Other values stay as they are, or null.
 */
export function blankValue(field: Field, value: unknown): unknown {
	const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
	if (field.type === 'group') {
		const group = isObject(value) ? value : {};
		return Object.fromEntries(field.fields.map((f) => [f.name, blankValue(f, group[f.name])]));
	}
	if (field.type === 'array' || field.type === 'blocks') {
		return (Array.isArray(value) ? value.filter(isObject) : []).map((row) => ({
			id: row.id,
			...(field.type === 'blocks' ? { blockType: row.blockType } : {}),
			...Object.fromEntries((rowFields(field, row) ?? []).map((f) => [f.name, blankValue(f, row[f.name])])),
		}));
	}
	return value ?? null;
}

/** The admin path a collection opens at: its list, or the editor for a singleton. */
export const collectionPath = (collection: Collection) =>
	collection.single ? `/${collection.slug}/edit` : `/${collection.slug}`;
