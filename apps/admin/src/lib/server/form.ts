import type { Collection } from '@brace-cms/schema';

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
	const doc: Record<string, unknown> = {};
	for (const field of collection.fields) {
		const value = input[field.name];
		const empty = value === undefined || value === null || (value === '' && !field.required);
		doc[field.name] = empty ? null : value;
	}
	return doc;
}
