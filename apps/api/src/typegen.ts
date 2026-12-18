// `brace-cms types`: the content model as TypeScript, for @brace-cms/cms/client.
import { eachFieldDeep, type Collection, type Config, type Field } from '@brace-cms/schema';
import { kindOf, type FilterKind } from './where.ts';

const literal = (value: string) => JSON.stringify(value);
const union = (values: string[]) => (values.length ? values.map(literal).join(' | ') : 'never');
const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : literal(name));

/** `blog-posts` → `BlogPosts`: from the slug, so that editing a label never renames a type. */
export const typeName = (slug: string) =>
	slug.replace(/(?:^|-+)([a-z0-9])/g, (_, ch: string) => ch.toUpperCase()).replace(/-/g, '');

const filterTypes: Record<Exclude<FilterKind, 'select'>, string> = {
	text: 'brace.TextFilter',
	number: 'brace.NumberFilter',
	date: 'brace.DateFilter',
	datetime: 'brace.DatetimeFilter',
	boolean: 'brace.BooleanFilter',
	id: 'brace.IdFilter',
	ids: 'brace.IdsFilter',
	other: 'brace.ExistsFilter',
};

const flagTypeOf = (type: string) => (type === 'json' ? 'unknown' : type);

/** The `flags` member of `Schema`: each key of the config's flags and the type of its value. */
const flagsOf = ({ flags }: Config) =>
	flags ? `\tflags: {\n${flags.map((f) => `\t\t${key(f.key)}: ${flagTypeOf(f.type)};\n`).join('')}\t};\n` : '';

export function generateTypes(full: Config): string {
	// the collections brace-cms keeps for itself, such as the flags, are read with their own calls
	const config = { ...full, collections: full.collections.filter((c) => !c.system) };
	const names = new Map<string, string>();
	const taken = new Set(['Locale', 'Site', 'Schema']);
	/** The collections whose type depends on how deep it is read. */
	const deep = new Set<string>();
	for (const { slug, fields } of config.collections) {
		const name = typeName(slug);
		if (taken.has(name)) throw new Error(`collection "${slug}": its type name ${name} is taken; rename the collection`);
		taken.add(name);
		names.set(slug, name);
		eachFieldDeep(fields, (field) => {
			if (field.type === 'relation' || field.type === 'upload') deep.add(slug);
		});
	}

	const valueType = (field: Field, indent: string): string => {
		switch (field.type) {
			case 'number':
			case 'boolean':
				return field.type;
			case 'money':
				return `{ amount: number; currency: ${field.currency ? literal(field.currency) : 'string'} }`;
			case 'json':
				return 'unknown';
			case 'richText':
				return 'brace.RichTextNode';
			case 'embed':
				return 'brace.Embed';
			case 'tags':
				return 'string[]';
			case 'select':
				return union(field.options.map((o) => o.value));
			case 'relation': {
				const target = names.get(field.to)!;
				const ref = `brace.Relation<${deep.has(field.to) ? `${target}<brace.Less<D>>` : target}, D>`;
				return field.many ? `${ref}[]` : ref;
			}
			case 'upload':
				return field.many ? 'brace.Upload<D>[]' : 'brace.Upload<D>';
			case 'group':
				return `{\n${members(field.fields, `${indent}\t`)}${indent}}`;
			case 'array':
				return `{\n${indent}\tid: string;\n${members(field.fields, `${indent}\t`)}${indent}}[]`;
			case 'blocks': {
				const blocks = field.blocks.map(
					(block) =>
						`{\n${indent}\t\tid: string;\n${indent}\t\tblockType: ${literal(block.slug)};\n${members(block.fields, `${indent}\t\t`)}${indent}\t}`,
				);
				return `(\n${indent}\t| ${blocks.join(`\n${indent}\t| `)}\n${indent})[]`;
			}
			default:
				return 'string';
		}
	};

	const members = (fields: Field[], indent: string): string =>
		fields
			.map((field) => {
				// missing groups and lists are filled in; other values are certain only when required
				const filled =
					(field.type === 'group' || field.type === 'array' || field.type === 'blocks') && !field.localized;
				const always = !field.access?.read && (filled || (field.required && !field.condition));
				const type = valueType(field, indent);
				const nullable = always || type === 'unknown' ? type : `${type} | null`;
				return `${indent}${field.name}${always ? '' : '?'}: ${nullable};\n`;
			})
			.join('');

	const interfaceOf = ({ slug, fields, tree }: Collection) => {
		const head = `export interface ${names.get(slug)}${deep.has(slug) ? '<D extends brace.Depth = 0>' : ''} {`;
		const system = ['id', 'createdAt', 'updatedAt', 'publishedAt'].map((name) => `\t${name}: string;\n`).join('');
		return `${head}\n${system}${tree ? '\tpath?: string | null;\n' : ''}${members(fields, '\t')}}\n`;
	};

	const entryOf = (collection: Collection) => {
		const { slug, fields, single, workflow } = collection;
		const name = names.get(slug)!;
		const where = single
			? '{}'
			: `{\n${[
					'id?: brace.IdFilter',
					...['createdAt', 'updatedAt', 'publishedAt'].map((n) => `${n}?: brace.DatetimeFilter`),
					// the API refuses to filter by a field with a read rule
					...fields
						.filter((field) => !field.access?.read)
						.flatMap((field) => {
							const kind = kindOf(field);
							const type =
								kind === 'select' && field.type === 'select'
									? `brace.SelectFilter<${union(field.options.map((o) => o.value))}>`
									: filterTypes[kind as Exclude<FilterKind, 'select'>];
							// the amount and the currency of a money field are filtered on as `price.amount` and `price.currency`
							return field.type === 'money'
								? [
										`${field.name}?: ${type}`,
										`${key(`${field.name}.amount`)}?: ${filterTypes.number}`,
										`${key(`${field.name}.currency`)}?: ${filterTypes.text}`,
									]
								: [`${field.name}?: ${type}`];
						}),
				]
					.map((line) => `\t\t\t\t${line};\n`)
					.join('')}\t\t\t}`;
		const sort = single
			? []
			: [
					// a money field is sorted by its amount
					...fields.flatMap((f) =>
						f.type === 'money' ? [f.name, `${f.name}.amount`, `${f.name}.currency`] : [f.name],
					),
					'createdAt',
					'updatedAt',
					'publishedAt',
					...(collection.orderable ? ['order'] : []),
				];
		return [
			`\t\t${key(slug)}: {`,
			`\t\t\tsingle: ${!!single};`,
			`\t\t\tdoc: ${deep.has(slug) ? `{ [D in brace.Depth]: ${name}<D> }` : `Record<brace.Depth, ${name}>`};`,
			`\t\t\tstage: ${union(workflow?.stages.map((s) => s.name) ?? [])};`,
			`\t\t\tsort: ${union(sort)};`,
			`\t\t\twhere: ${where};`,
			'\t\t};\n',
		].join('\n');
	};

	return [
		'// Written by `brace-cms types`. Run it again after changing the config; edits here are lost.\n',
		"import type * as brace from '@brace-cms/cms/client';\n",
		`export type Locale = ${union(config.localization?.locales ?? [])};\nexport type Site = ${union(config.sites?.map((s) => s.name) ?? [])};\n`,
		...config.collections.map(interfaceOf),
		`export type Schema = {\n\tlocale: Locale;\n\tsite: Site;\n\tcollections: {\n${config.collections.map(entryOf).join('')}\t};\n${flagsOf(full)}};\n`,
	].join('\n');
}
