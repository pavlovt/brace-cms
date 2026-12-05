import { rowFields, type Collection, type Field } from '@brace-cms/schema';

/**
 * Reads the entry the edit form submits as JSON in its `doc` field. Only the collection's
 * fields are kept, and an empty optional value becomes null, so saving clears it.
 */
export function formToDoc(collection: Collection, form: FormData): Record<string, unknown> {
	let input: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(String(form.get('doc') ?? '{}'));
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
	} catch {
		// a broken submission saves nothing new; the API then reports the required fields
	}
	return cleanDoc(collection, input);
}

/** Keeps only the collection's fields, at every depth, with empty optional values as null. */
export const cleanDoc = (collection: Collection, input: Record<string, unknown>) => clean(collection.fields, input);

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keeps only the fields, at every depth, with empty optional values as null. */
function clean(fields: Field[], input: Record<string, unknown>): Record<string, unknown> {
	const doc: Record<string, unknown> = {};
	for (const field of fields) {
		const value = input[field.name];
		if (field.localized) {
			// one value per locale; a locale left blank is cleared, and the API says if the default one is needed
			const plain = { ...field, localized: false, required: false } as Field;
			const map = isObject(value) ? value : {};
			doc[field.name] = Object.fromEntries(
				Object.entries(map).map(([code, v]) => {
					const cleaned = cleanValue(plain, v);
					return [code, isBlank(cleaned) ? null : cleaned];
				}),
			);
		} else doc[field.name] = cleanValue(field, value);
	}
	return doc;
}

/** Whether a cleaned value has nothing in it: null, an empty string or list, or a group of such. */
function isBlank(value: unknown): boolean {
	if (value === undefined || value === null || value === '') return true;
	if (Array.isArray(value)) return value.length === 0;
	if (isObject(value) && !('type' in value && value.type === 'doc')) return Object.values(value).every(isBlank);
	return false;
}

/** One field's value, cleaned. */
function cleanValue(field: Field, value: unknown): unknown {
	if (field.type === 'group') return clean(field.fields, isObject(value) ? value : {});
	if (field.type === 'array' || field.type === 'blocks') {
		return (Array.isArray(value) ? value.filter(isObject) : []).map((row) => ({
			id: row.id,
			...(field.type === 'blocks' ? { blockType: row.blockType } : {}),
			...clean(rowFields(field, row) ?? [], row),
		}));
	}
	const empty = value === undefined || value === null || (value === '' && !field.required);
	return empty ? null : value;
}
