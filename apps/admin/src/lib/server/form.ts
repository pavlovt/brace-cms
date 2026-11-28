import type { Collection } from '@brace-cms/schema';

/**
 * Turns the submitted form into a document for the API. An empty optional
 * field becomes null, so saving clears it.
 */
export function formToDoc(collection: Collection, form: FormData): Record<string, unknown> {
	const doc: Record<string, unknown> = {};
	for (const field of collection.fields) {
		const raw = form.get(field.name);
		const text = typeof raw === 'string' ? raw : '';
		switch (field.type) {
			case 'boolean':
				// an unchecked checkbox sends nothing
				doc[field.name] = text === 'on' || text === 'true';
				break;
			case 'number':
				doc[field.name] = text.trim() === '' ? null : Number(text);
				break;
			case 'relation':
				if (field.many) {
					doc[field.name] = form.getAll(field.name).filter((v) => typeof v === 'string' && v !== '');
					break;
				}
				doc[field.name] = text === '' ? null : text;
				break;
			default:
				doc[field.name] = text === '' && !field.required ? null : text;
		}
	}
	return doc;
}
