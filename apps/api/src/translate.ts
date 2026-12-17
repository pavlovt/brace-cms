// Machine translation through DeepL: finds the text in a localized value and puts the translations back.
import { rowFields, type Field, type RichTextNode, type TranslationConfig } from '@brace-cms/schema';

/** One string of a value, and how to replace it. */
export type Text = { text: string; set: (translated: string) => void };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The strings of a field's value that are words to translate. `set` changes `holder[key]` in place. */
export function textsOf(field: Field, holder: Record<string, unknown>, key: string, out: Text[] = []): Text[] {
	const value = holder[key];
	if (field.type === 'text' || field.type === 'textarea') {
		if (typeof value === 'string' && value.trim()) out.push({ text: value, set: (t) => (holder[key] = t) });
	} else if (field.type === 'richText') {
		if (isObject(value)) richTexts(value as unknown as RichTextNode, out);
	} else if (field.type === 'group') {
		if (isObject(value)) for (const inner of field.fields) textsOf(inner, value, inner.name, out);
	} else if (field.type === 'array' || field.type === 'blocks') {
		for (const row of Array.isArray(value) ? value : []) {
			if (isObject(row)) for (const inner of rowFields(field, row) ?? []) textsOf(inner, row, inner.name, out);
		}
	}
	return out;
}

/** Text node by node, so links and bold stay where they are. Code is left as written. */
function richTexts(node: RichTextNode, out: Text[]) {
	if (node.type === 'codeBlock' || node.marks?.some((m) => m.type === 'code')) return;
	if (node.type === 'text' && node.text?.trim()) out.push({ text: node.text, set: (t) => (node.text = t) });
	for (const child of node.content ?? []) richTexts(child, out);
}

/** The site's locale as DeepL names it. */
function deeplCode(config: TranslationConfig, locale: string, target: boolean) {
	// a source language has no region; a target one needs it for English and Portuguese
	if (!target) return locale.split('-')[0].toUpperCase();
	const own = config.deepl.locales?.[locale];
	if (own) return own;
	return { en: 'EN-US', pt: 'PT-PT' }[locale] ?? locale.toUpperCase();
}

export class TranslationFailed extends Error {}

/** DeepL's limit of texts in one request. */
const batch = 50;

/** The texts in another language, in the same order. */
export async function translate(
	config: TranslationConfig,
	texts: string[],
	from: string,
	to: string,
	fetchFn: typeof fetch = fetch,
) {
	const { key } = config.deepl;
	const host = key.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com';
	const out: string[] = [];
	for (let at = 0; at < texts.length; at += batch) {
		const text = texts.slice(at, at + batch);
		let translations: { text: string }[];
		try {
			const res = await fetchFn(`https://${host}/v2/translate`, {
				method: 'POST',
				headers: { authorization: `DeepL-Auth-Key ${key}`, 'content-type': 'application/json' },
				body: JSON.stringify({
					text,
					source_lang: deeplCode(config, from, false),
					target_lang: deeplCode(config, to, true),
				}),
				signal: AbortSignal.timeout(30_000),
			});
			if (!res.ok) {
				const why =
					res.status === 403
						? 'the key was refused'
						: res.status === 456
							? 'the character limit is used up'
							: 'the request was refused';
				throw new TranslationFailed(`DeepL answered ${res.status}: ${why}`);
			}
			translations = ((await res.json()) as { translations: { text: string }[] }).translations;
		} catch (e) {
			if (e instanceof TranslationFailed) throw e;
			throw new TranslationFailed(`DeepL could not be reached: ${(e as Error).message}`);
		}
		if (translations?.length !== text.length) throw new TranslationFailed('DeepL answered with something unexpected');
		out.push(...translations.map((t) => t.text));
	}
	return out;
}
