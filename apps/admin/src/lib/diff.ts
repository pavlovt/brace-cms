import { formatMoneyInput, isMoney, richTextToText, type Field } from '@brace-cms/schema';

export type DiffPart = { text: string; change: 'same' | 'removed' | 'added' };

/** Above this many words on either side, a diff shows the whole old and new text instead. */
const maxWords = 3000;

/**
 * The words removed and added to turn `before` into `after`, keeping spaces and line breaks.
 * Uses the longest common subsequence of words.
 */
export function diffWords(before: string, after: string): DiffPart[] {
	const a = before.split(/(\s+)/).filter(Boolean);
	const b = after.split(/(\s+)/).filter(Boolean);
	if (a.length > maxWords || b.length > maxWords) {
		return [
			{ text: before, change: 'removed' },
			{ text: after, change: 'added' },
		];
	}
	// lengths[i][j]: the longest common run of a[i..] and b[j..]
	const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
		}
	}
	const parts: DiffPart[] = [];
	const push = (text: string, change: DiffPart['change']) => {
		const last = parts[parts.length - 1];
		if (last?.change === change) last.text += text;
		else parts.push({ text, change });
	};
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			push(a[i], 'same');
			i++;
			j++;
		} else if (lengths[i + 1][j] >= lengths[i][j + 1]) push(a[i++], 'removed');
		else push(b[j++], 'added');
	}
	while (i < a.length) push(a[i++], 'removed');
	while (j < b.length) push(b[j++], 'added');
	return parts;
}

/** A field's value as text to compare: words for text and rich text, indented JSON otherwise. */
export function comparable(field: Field, value: unknown): string {
	if (value == null || value === '') return '';
	if (field.type === 'richText') return richTextToText(value);
	// the same text in every language, so that two versions are compared by what they hold
	if (field.type === 'money' && isMoney(value))
		return `${formatMoneyInput(value.amount, value.currency)} ${value.currency}`;
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return JSON.stringify(value, null, 2);
}

/** The fields that differ between two versions of an entry, each with its word diff. */
export function diffEntry(fields: Field[], before: Record<string, unknown>, after: Record<string, unknown>) {
	return fields
		.map((field) => {
			const a = comparable(field, before[field.name]);
			const b = comparable(field, after[field.name]);
			return a === b ? null : { field, parts: diffWords(a, b) };
		})
		.filter((change) => change !== null);
}
