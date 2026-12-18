import { json } from '@sveltejs/kit';
import type { Collection } from '@brace-cms/schema';

/** What the API answered a request for AI help, passed on as it is: the page words the errors, never the provider's text. */
export function relay(
	result: { ok: true; data: unknown } | { ok: false; status: number; body: Record<string, unknown> },
) {
	if (result.ok) return json(result.data);
	const retryAfter = Number(result.body.retryAfter);
	return json(result.body, {
		status: result.status,
		...(result.status === 429 && retryAfter > 0 ? { headers: { 'retry-after': String(retryAfter) } } : {}),
	});
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The form's values for one language, as a save of that language alone would send them: a localized field holds its
 * value in `locale`, not a map of languages. Without a locale (a site without localization) the values stay as they are.
 */
export function inLanguage(collection: Collection, doc: Record<string, unknown>, locale: string | undefined) {
	if (!locale) return doc;
	return Object.fromEntries(
		collection.fields.map((field) => {
			const value = doc[field.name];
			return [
				field.name,
				field.localized && isObject(value) ? (Object.hasOwn(value, locale) ? value[locale] : null) : value,
			];
		}),
	);
}
