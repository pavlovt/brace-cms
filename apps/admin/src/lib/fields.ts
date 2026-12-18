import {
	cleanEmbed,
	formatMoney,
	isMoney,
	rowFields,
	stageLabel,
	type Collection,
	type Field,
} from '@brace-cms/schema';

/** The field shown as an entry's title. */
export function titleField(collection: Collection): string | undefined {
	return collection.useAsTitle ?? collection.fields.find((f) => f.type === 'text')?.name;
}

/**
 * An entry's title. A localized title arrives as a map of locales when the entry was read with
 * `locale=all`: the one in `locale` if it has text, else the first that has.
 */
export function entryTitle(
	collection: Collection,
	doc: Record<string, unknown>,
	fallback: string,
	locale?: string,
): string {
	const name = titleField(collection);
	let value = name ? doc[name] : undefined;
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		const map = value as Record<string, unknown>;
		value = (locale && map[locale]) || Object.values(map).find((v) => typeof v === 'string' && v !== '');
	}
	return typeof value === 'string' && value !== '' ? value : fallback;
}

/** A workflow stage's label, by its name. */
export function stageText(collection: Collection, name: unknown): string {
	const stage = collection.workflow?.stages.find((s) => s.name === name);
	return stage ? stageLabel(stage) : String(name ?? '');
}

/** The fields shown as list columns after the title: short values only. */
export function listColumns(collection: Collection, chosen?: string[]): Field[] {
	const fields = listable(collection);
	// those asked for, or the first few
	return chosen?.length ? fields.filter((f) => chosen.includes(f.name)) : fields.slice(0, 3);
}

/** The fields that read well in a table cell, apart from the title, which is always shown. */
export function listable(collection: Collection): Field[] {
	const title = titleField(collection);
	return collection.fields.filter(
		(f) =>
			f.name !== title &&
			!['textarea', 'richText', 'json', 'group', 'array', 'blocks', 'upload'].includes(f.type) &&
			!(f.type === 'relation' && f.many),
	);
}

/** A field's value as plain text for a table cell. `locale` is the language the admin is shown in, for money. */
export function cellText(field: Field, value: unknown, relationTitle?: string, locale?: string): string {
	if (value == null || value === '') return '—';
	switch (field.type) {
		case 'boolean':
			return value ? '✓' : '—';
		case 'select':
			return field.options.find((o) => o.value === value)?.label ?? String(value);
		case 'relation':
			return relationTitle ?? String(value);
		case 'embed':
			return cleanEmbed(value)?.title ?? '—';
		case 'money':
			return isMoney(value) ? formatMoney(value, locale) : '—';
		case 'tags':
			return Array.isArray(value) && value.length ? value.join(', ') : '—';
		case 'datetime':
			// the same text on the server and in the browser, whatever their time zones
			return String(value).slice(0, 16).replace('T', ' ') + ' UTC';
		default:
			return String(value);
	}
}

/**
 * A value ready to edit: groups become objects and arrays lists, all the way down, so every
 * input has something to bind to. Other values stay as they are, or null. A localized field
 * becomes a map with one such value per locale in `locales`.
 */
export function blankValue(field: Field, value: unknown, locales?: string[]): unknown {
	const isObject = (v: unknown): v is Record<string, unknown> =>
		typeof v === 'object' && v !== null && !Array.isArray(v);
	if (field.localized && locales) {
		const map = isObject(value) ? value : {};
		const plain = { ...field, localized: false } as Field;
		return Object.fromEntries(locales.map((code) => [code, blankValue(plain, map[code])]));
	}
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

/**
 * The context key of the entry's JSON texts that do not parse yet, and of money texts that are not an amount yet, a map
 * from the field's draft key to its text.
 * The page owns the map, so a language switch, a remount or a save cannot drop a draft; see FieldInput.
 */
export const jsonDrafts = Symbol('json drafts');

/** Whether a path or draft key (`notes.bg`, `blocks.bg.3.text`) is inside a localized field's value in that locale. */
export function inLocale(collection: Collection, path: string, code: string): boolean {
	return collection.fields.some(
		(f) => f.localized && (path === `${f.name}.${code}` || path.startsWith(`${f.name}.${code}.`)),
	);
}
