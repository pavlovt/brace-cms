// What the content-type builder's pages share.
import type { Collection, Field } from '@brace-cms/schema';

/** `GET /api/builder`. */
export type BuilderInfo = {
	file: string;
	/** The collections of the file, as written. */
	collections: Collection[];
	loaded: string;
	current: string;
	/** The slugs of the file that cms.config.ts imports. */
	imported: string[];
	/** What cms.config.ts adds in code. */
	code: Record<string, { collection: string[]; fields: string[] }>;
};

export type Preview = {
	renamed: { collection: string; from: string; to: string; entries: number }[];
	removed: { collection: string; field: string; entries: number }[];
	invalid: { collection: string; entries: number }[];
};

export const fieldTypes: Field['type'][] = [
	'text',
	'textarea',
	'richText',
	'number',
	'money',
	'boolean',
	'date',
	'datetime',
	'select',
	'relation',
	'upload',
	'slug',
	'email',
	'url',
	'color',
	'tags',
	'embed',
	'json',
	'group',
	'array',
	'blocks',
];

/** A field being edited: loosely typed, since its type can still change. */
export type FieldDraft = Record<string, unknown> & {
	name: string;
	type: Field['type'];
	label?: string;
	fields?: FieldDraft[];
	blocks?: { slug: string; label?: string; fields: FieldDraft[] }[];
};

/** The settings every type has; the others go when the type changes. */
const common = ['name', 'type', 'label', 'required', 'condition', 'localized'];

export function changeType(field: FieldDraft, type: Field['type']) {
	for (const key of Object.keys(field)) if (!common.includes(key)) delete field[key];
	field.type = type;
	if (type === 'select') field.options = [{ value: 'one' }];
	if (type === 'relation') field.to = '';
	// a price per language is not supported
	if (type === 'money') delete field.localized;
	if (type === 'group' || type === 'array') field.fields = [{ name: 'title', type: 'text' }];
	if (type === 'blocks') field.blocks = [{ slug: 'text', fields: [{ name: 'text', type: 'textarea' }] }];
}
