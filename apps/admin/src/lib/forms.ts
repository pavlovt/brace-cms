// What the pages about form submissions share.
import type { Field } from '@brace-cms/schema';

/** `GET /api/forms`. */
export type FormInfo = {
	slug: string;
	label: string | null;
	fields: Field[];
	store: boolean;
	retentionDays: number | null;
	count: number;
};

export type Submission = Record<string, unknown> & { id: string; createdAt: string };

/** The filter and page of a submissions list, as `?…` for a link back to it; anything else in `raw` is dropped. */
export function listQuery(raw: string | null): string {
	const kept = new URLSearchParams(
		[...new URLSearchParams(raw ?? '')].filter(([key]) => key === 'page' || key.startsWith('where[')),
	);
	return kept.size ? `?${kept}` : '';
}

/** Fields with short values, which fit a table cell. */
export const shortFields = (fields: Field[]) =>
	fields.filter((f) => !['textarea', 'richText', 'json', 'group', 'array', 'blocks'].includes(f.type));

/** The filter operators the admin offers for a field; none for those that can't be filtered on. */
export function operatorsOf(field: Field | 'createdAt'): ('contains' | 'eq' | 'gt' | 'lt')[] {
	const type = field === 'createdAt' ? 'datetime' : field.type;
	if (type === 'number' || type === 'date') return ['eq', 'gt', 'lt'];
	if (type === 'datetime') return ['gt', 'lt'];
	if (type === 'boolean' || type === 'select') return ['eq'];
	if (['text', 'textarea', 'email', 'url', 'color'].includes(type)) return ['contains', 'eq'];
	return [];
}
