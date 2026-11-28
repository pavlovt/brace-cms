import * as v from 'valibot';

interface BaseField {
	/** Key in the stored document. */
	name: string;
	label?: string;
	required?: boolean;
}

export interface TextField extends BaseField {
	type: 'text';
	maxLength?: number;
}

export interface TextareaField extends BaseField {
	type: 'textarea';
}

export interface NumberField extends BaseField {
	type: 'number';
	min?: number;
	max?: number;
}

export interface BooleanField extends BaseField {
	type: 'boolean';
}

/** A calendar date stored as `YYYY-MM-DD`. */
export interface DateField extends BaseField {
	type: 'date';
}

export interface SelectField extends BaseField {
	type: 'select';
	options: { value: string; label?: string }[];
}

/** A reference to entries of another collection, stored as entry ids. */
export interface RelationField extends BaseField {
	type: 'relation';
	to: string;
	many?: boolean;
}

export type Field =
	| TextField
	| TextareaField
	| NumberField
	| BooleanField
	| DateField
	| SelectField
	| RelationField;

export type FieldType = Field['type'];

export interface Collection {
	/** URL-safe name, used in API paths: `/api/<slug>`. */
	slug: string;
	labels?: { singular?: string; plural?: string };
	/** The field shown as the entry's title in lists and relation pickers. */
	useAsTitle?: string;
	/** Who may use the collection without logging in. By default only users and API keys can. */
	access?: { read?: 'public' };
	fields: Field[];
}

export interface Config {
	collections: Collection[];
}

const slugPattern = /^[a-z][a-z0-9-]*$/;
const namePattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
/** Paths the API (`/api/<slug>`) or the admin (`/<slug>`) use for something else. */
const reservedSlugs = new Set(['collections', 'auth', 'keys', 'login', 'setup', 'backups']);
/** Keys the API adds to every document. */
const reservedNames = new Set(['id', 'createdAt', 'updatedAt', 'status']);

/** Checks the config and returns it unchanged. Throws on the first problem found. */
export function defineConfig(config: Config): Config {
	const slugs = new Set<string>();
	for (const collection of config.collections) {
		const where = `collection "${collection.slug}"`;
		if (!slugPattern.test(collection.slug)) {
			throw new Error(`${where}: the slug must match ${slugPattern}`);
		}
		if (reservedSlugs.has(collection.slug)) throw new Error(`${where}: the slug is reserved`);
		if (slugs.has(collection.slug)) throw new Error(`${where} is defined twice`);
		slugs.add(collection.slug);

		const names = new Set<string>();
		for (const field of collection.fields) {
			if (!namePattern.test(field.name)) {
				throw new Error(`${where}: field name "${field.name}" must match ${namePattern}`);
			}
			if (reservedNames.has(field.name)) {
				throw new Error(`${where}: field name "${field.name}" is reserved`);
			}
			if (names.has(field.name)) throw new Error(`${where}: field "${field.name}" is defined twice`);
			names.add(field.name);
			if (field.type === 'select' && field.options.length === 0) {
				throw new Error(`${where}: select field "${field.name}" has no options`);
			}
		}
		const read = collection.access?.read;
		if (read !== undefined && read !== 'public') {
			throw new Error(`${where}: access.read must be 'public' or left out`);
		}
		if (collection.useAsTitle && !names.has(collection.useAsTitle)) {
			throw new Error(`${where}: useAsTitle "${collection.useAsTitle}" is not a field`);
		}
	}
	for (const collection of config.collections) {
		for (const field of collection.fields) {
			if (field.type === 'relation' && !slugs.has(field.to)) {
				throw new Error(
					`collection "${collection.slug}": relation "${field.name}" points to unknown collection "${field.to}"`,
				);
			}
		}
	}
	return config;
}

const required = 'Required';

function fieldSchema(field: Field): v.GenericSchema {
	switch (field.type) {
		case 'text':
		case 'textarea': {
			const actions: v.PipeItem<string, string, v.BaseIssue<unknown>>[] = [];
			if (field.required) actions.push(v.nonEmpty(required));
			if (field.type === 'text' && field.maxLength !== undefined) {
				actions.push(v.maxLength(field.maxLength, `At most ${field.maxLength} characters`));
			}
			return v.pipe(v.string('Must be text'), ...actions);
		}
		case 'number': {
			const actions: v.PipeItem<number, number, v.BaseIssue<unknown>>[] = [];
			if (field.min !== undefined) actions.push(v.minValue(field.min, `Must be at least ${field.min}`));
			if (field.max !== undefined) actions.push(v.maxValue(field.max, `Must be at most ${field.max}`));
			return v.pipe(v.number('Must be a number'), ...actions);
		}
		case 'boolean':
			return v.boolean('Must be true or false');
		case 'date':
			return v.pipe(v.string('Must be a date'), v.isoDate('Must be a date (YYYY-MM-DD)'));
		case 'select': {
			const values = field.options.map((option) => option.value);
			return v.picklist(values, `Must be one of: ${values.join(', ')}`);
		}
		case 'relation':
			return field.many
				? v.array(v.string('Must be an entry id'), 'Must be a list of entry ids')
				: v.string('Must be an entry id');
	}
}

/**
 * The schema of a whole document. Unknown keys are rejected. With `partial`,
 * every field is optional, for updates that send only the changed fields.
 */
export function documentSchema(collection: Collection, { partial = false } = {}) {
	const entries: Record<string, v.GenericSchema> = {};
	for (const field of collection.fields) {
		const schema = fieldSchema(field);
		// null clears an optional field
		entries[field.name] =
			field.required && !partial ? schema : v.optional(v.nullable(schema));
	}
	return v.strictObject(entries);
}

export type Issues = Record<string, string[]>;

/** Validates a document and returns either the output or the messages per field. */
export function validate(
	collection: Collection,
	input: unknown,
	options?: { partial?: boolean },
): { ok: true; data: Record<string, unknown> } | { ok: false; issues: Issues } {
	const result = v.safeParse(documentSchema(collection, options), input);
	if (result.success) return { ok: true, data: result.output };
	const issues: Issues = {};
	for (const issue of result.issues) {
		const key = v.getDotPath(issue) ?? '';
		let message = issue.message;
		// strictObject reports both missing and unknown keys itself
		if (issue.type === 'strict_object') message = issue.input === undefined ? required : 'Unknown field';
		(issues[key] ??= []).push(message);
	}
	return { ok: false, issues };
}

/** The field's label, or its name as words: `publishedOn` → "Published on". */
export function fieldLabel(field: Field): string {
	if (field.label) return field.label;
	const words = field.name.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function collectionLabel(collection: Collection, plural = true): string {
	const labels = collection.labels;
	return (plural ? labels?.plural : labels?.singular) ?? collection.slug;
}
