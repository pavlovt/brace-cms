// Where an entry or a collection stands in the other languages, as the API reports it, and how the admin says it.
import { type Field, richTextToText, rowFields } from '@brace-cms/schema';
import { m } from './paraglide/messages.js';
import { getLocale } from './paraglide/runtime.js';

export type TranslationStatus = 'ok' | 'missing' | 'outdated' | 'review';
export type Translations = Record<string, { status: TranslationStatus; fields: Record<string, TranslationStatus> }>;
/** How many entries of a collection have each status, by locale. */
export type TranslationCounts = Record<string, Record<TranslationStatus, number>>;

/** Worst first, as they are shown. */
export const translationStatuses: TranslationStatus[] = ['missing', 'outdated', 'review', 'ok'];

export const translationText = (status: TranslationStatus | undefined) =>
	status === 'missing'
		? m.locale_missing()
		: status === 'outdated'
			? m.locale_outdated()
			: status === 'review'
				? m.locale_review()
				: m.locale_ok();

/** The dot beside a language or a field; `data-status` picks its colour. */
export const statusDot =
	'size-2 rounded-full data-[status=missing]:bg-destructive data-[status=outdated]:bg-amber-500 data-[status=review]:bg-sky-500 data-[status=ok]:bg-emerald-500';

/** A language's name in the admin's language, or its code. */
export function languageName(code: string): string {
	try {
		return new Intl.DisplayNames(getLocale(), { type: 'language' }).of(code) ?? code;
	} catch {
		return code;
	}
}

/** The words of a value, a line per piece, to read beside their translation; empty for a value without any. */
export function wordsOf(field: Field, value: unknown): string {
	const inside = (fields: Field[], row: unknown) =>
		row && typeof row === 'object'
			? fields.map((inner) => wordsOf(inner, (row as Record<string, unknown>)[inner.name]))
			: [];
	if (field.type === 'text' || field.type === 'textarea') return typeof value === 'string' ? value.trim() : '';
	if (field.type === 'richText') return value ? richTextToText(value).trim() : '';
	if (field.type === 'group') return inside(field.fields, value).filter(Boolean).join('\n');
	if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value))
		return value
			.flatMap((row) => inside(rowFields(field, row) ?? [], row))
			.filter(Boolean)
			.join('\n');
	return '';
}
