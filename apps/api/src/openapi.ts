// The OpenAPI 3.1 description of the API, made from the config for the collections a caller may read.
import { createHash } from 'node:crypto';
import { listEndpoints, type Collection, type Config, type Field } from '@brace-cms/schema';
import { typeName } from './typegen.ts';
import { kindOf, kindOps, type FilterKind, type Operator } from './where.ts';

export type JsonSchema = Record<string, unknown>;

// a dot can't come out of a slug, so these never clash with a collection's name
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const string: JsonSchema = { type: 'string' };
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
	type: 'object',
	properties,
	...(required.length ? { required } : {}),
});
const array = (items: JsonSchema): JsonSchema => ({ type: 'array', items });
const nullable = (schema: JsonSchema): JsonSchema => ({ anyOf: [schema, { type: 'null' }] });

/** `read` is a document as it is returned; `write` is what a request sends. */
type Shape = 'read' | 'write';

const valueSchema = (field: Field, shape: Shape, included: Set<string>): JsonSchema => {
	const inside = (fields: Field[]) => fieldSchemas(fields, shape, included);
	switch (field.type) {
		case 'number':
			return {
				type: 'number',
				...(field.min !== undefined ? { minimum: field.min } : {}),
				...(field.max !== undefined ? { maximum: field.max } : {}),
			};
		case 'boolean':
			return { type: 'boolean' };
		case 'money':
			return object(
				{
					amount: {
						type: 'integer',
						description: 'In the smallest unit of the currency, such as cents: 1250 is 12.50 EUR.',
						...(field.min !== undefined ? { minimum: field.min } : {}),
						...(field.max !== undefined ? { maximum: field.max } : {}),
					},
					currency: field.currency ? { const: field.currency } : { type: 'string', pattern: '^[A-Z]{3}$' },
				},
				['amount', 'currency'],
			);
		case 'json':
			return {};
		case 'richText':
			return ref('brace.RichText');
		case 'select':
			return { type: 'string', enum: field.options.map((o) => o.value) };
		case 'email':
			return { type: 'string', format: 'email' };
		case 'url':
			return { type: 'string', format: 'uri' };
		case 'date':
			return { type: 'string', format: 'date' };
		case 'datetime':
			return { type: 'string', format: 'date-time' };
		case 'color':
			return { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
		case 'tags':
			return array(string);
		case 'embed':
			// a request sends the link
			return shape === 'write'
				? { type: 'string', format: 'uri' }
				: object(
						{
							url: string,
							provider: string,
							title: string,
							html: string,
							author: string,
							thumbnail: string,
							width: { type: 'number' },
							height: { type: 'number' },
						},
						['url', 'provider', 'title', 'html'],
					);
		case 'relation':
		case 'upload': {
			const target = field.type === 'upload' ? 'brace.Media' : included.has(field.to) ? typeName(field.to) : null;
			// with depth, an id is filled in with the entry or the file
			const one = shape === 'read' && target ? { anyOf: [string, ref(target)] } : string;
			return field.many ? array(one) : one;
		}
		case 'group': {
			const { properties, required } = inside(field.fields);
			return object(properties, required);
		}
		case 'array': {
			const { properties, required } = inside(field.fields);
			return array(object({ id: string, ...properties }, required));
		}
		case 'blocks':
			return array({
				oneOf: field.blocks.map((block) => {
					const { properties, required } = inside(block.fields);
					return object({ id: string, blockType: { const: block.slug }, ...properties }, ['blockType', ...required]);
				}),
			});
		default:
			return string;
	}
};

const fieldSchemas = (fields: Field[], shape: Shape, included: Set<string>) => {
	const properties: Record<string, JsonSchema> = {};
	const required: string[] = [];
	for (const field of fields) {
		// a field with a condition or a read rule may be missing; an empty slug is filled in on save
		const always =
			!!field.required && !field.condition && !field.access?.read && !(shape === 'write' && field.type === 'slug');
		if (always) required.push(field.name);
		const value = valueSchema(field, shape, included);
		const schema = always || field.type === 'json' ? value : nullable(value);
		properties[field.name] = field.localized
			? { ...schema, description: 'Localized: with locale=all, an object with a value per locale.' }
			: schema;
	}
	return { properties, required };
};

const query = (name: string, schema: JsonSchema, description?: string) => ({
	name,
	in: 'query',
	schema,
	...(description ? { description } : {}),
});

const whereSchema = (collection: Collection): JsonSchema => {
	const system: [string, FilterKind][] = [
		['id', 'id'],
		['createdAt', 'datetime'],
		['updatedAt', 'datetime'],
		['publishedAt', 'datetime'],
	];
	// a field with a read rule can't be filtered by
	const fields = collection.fields
		.filter((f) => !f.access?.read)
		.flatMap((f): [string, FilterKind][] =>
			f.type === 'money'
				? [
						[f.name, kindOf(f)],
						[`${f.name}.amount`, 'number'],
						[`${f.name}.currency`, 'text'],
					]
				: [[f.name, kindOf(f)]],
		);
	const op = (kind: FilterKind, name: Operator): JsonSchema =>
		name === 'exists' || kind === 'boolean' ? { type: 'boolean' } : kind === 'number' ? { type: 'number' } : string;
	return object(
		Object.fromEntries(
			[...system, ...fields].map(([name, kind]) => [
				name,
				object(Object.fromEntries(kindOps[kind].map((o) => [o, op(kind, o)]))),
			]),
		),
	);
};

export function generateOpenApi(config: Config, collections: Collection[]): Record<string, unknown> {
	const included = new Set(collections.map((c) => c.slug));
	const localization = config.localization;
	const sites = config.sites;

	const schemas: Record<string, JsonSchema> = {
		'brace.Error': object({ error: string }, ['error']),
		'brace.Invalid': object(
			{
				error: { const: 'invalid' },
				issues: { type: 'object', additionalProperties: array(string) },
				details: {
					type: 'object',
					additionalProperties: array({ type: ['object', 'null'], required: ['code'], additionalProperties: true }),
				},
			},
			['error', 'issues'],
		),
		'brace.Media': {
			...object({ id: string, url: string, filename: string, mimeType: string, alt: string }, ['id']),
			additionalProperties: true,
		},
		'brace.RichText': {
			...object({ type: string, content: array(ref('brace.RichText')), text: string }, ['type']),
			additionalProperties: true,
		},
	};
	const paths: Record<string, Record<string, unknown>> = {};

	const json = (schema: JsonSchema) => ({ 'application/json': { schema } });
	const answer = (description: string, schema?: JsonSchema) => ({
		description,
		...(schema ? { content: json(schema) } : {}),
	});
	const failures = {
		400: answer('Invalid input', ref('brace.Invalid')),
		401: answer('A token is needed', ref('brace.Error')),
		403: answer('The token doesn’t allow this', ref('brace.Error')),
		404: answer('Not found', ref('brace.Error')),
	};
	const signedIn = [{ bearer: [] }];
	const open = [{}, { bearer: [] }];

	const site = sites
		? [
				query(
					'site',
					{ type: 'string', enum: sites.map((s) => s.name) },
					'Default: the site of the request’s host, or the first.',
				),
			]
		: [];
	const language = localization
		? [
				query('locale', { type: 'string', enum: [...localization.locales, 'all'] }),
				query('fallback', { type: 'string', enum: [...localization.locales, 'none'] }),
			]
		: [];
	const draft = query('draft', { type: 'string', enum: ['1'] }, 'Read drafts; needs the rights to write.');
	const publish = query('publish', { type: 'string', enum: ['1'] }, 'Publish the result too.');

	for (const collection of collections) {
		const { slug, single } = collection;
		const name = typeName(slug);
		const read = fieldSchemas(collection.fields, 'read', included);
		const write = fieldSchemas(collection.fields, 'write', included);
		const system = Object.fromEntries(['id', 'createdAt', 'updatedAt', 'publishedAt'].map((key) => [key, string]));
		const path: Record<string, JsonSchema> = collection.tree ? { path: { type: ['string', 'null'] } } : {};
		schemas[name] = object({ ...system, status: string, ...path, ...read.properties }, [
			'id',
			'createdAt',
			'updatedAt',
			...read.required,
		]);
		schemas[`${name}.Create`] = object(write.properties, write.required);
		schemas[`${name}.Patch`] = object(write.properties);

		const readSecurity = collection.access?.read === 'public' ? open : signedIn;
		const depth = query('depth', { type: 'integer', minimum: 0, maximum: 3 }, 'Fill in relations and uploads.');
		const select = query('select', string, `Comma-separated: ${collection.fields.map((f) => f.name).join(', ')}.`);
		const reading = [draft, depth, select, ...language, ...site];
		const writing = [...language, ...site];
		const id = { name: 'id', in: 'path', required: true, schema: string };

		const op = (action: string, summary: string, rest: Record<string, unknown>) => ({
			operationId: `${action}_${slug}`,
			summary,
			tags: [slug],
			...rest,
		});
		const body = (schema: string) => ({ required: true, content: json(ref(schema)) });
		const doc = (description: string) => ({ ...failures, 200: answer(description, ref(name)) });

		const base = `/api/${slug}`;
		const item = single ? base : `${base}/{id}`;
		const itemParameters = single ? [] : [id];

		if (!single) {
			schemas[`${name}.List`] = object(
				{ docs: array(ref(name)), total: { type: 'integer' }, page: { type: 'integer' }, limit: { type: 'integer' } },
				['docs', 'total', 'page', 'limit'],
			);
			const sort = [
				// a money field is sorted by its amount
				...collection.fields.flatMap((f) =>
					f.type === 'money' ? [f.name, `${f.name}.amount`, `${f.name}.currency`] : [f.name],
				),
				'createdAt',
				'updatedAt',
				'publishedAt',
				...(collection.orderable ? ['order'] : []),
			];
			paths[base] = {
				get: op('list', `List ${slug}`, {
					security: readSecurity,
					parameters: [
						query('limit', { type: 'integer', minimum: 1, maximum: 100 }),
						query('page', { type: 'integer', minimum: 1 }),
						query('sort', { type: 'string', enum: sort.flatMap((s) => [s, `-${s}`]) }),
						query('q', string, 'The title contains this.'),
						query('search', string, 'Full-text search.'),
						{ ...query('where', whereSchema(collection)), style: 'deepObject', explode: true },
						...reading,
					],
					responses: { ...failures, 200: answer('A page of entries', ref(`${name}.List`)) },
				}),
				post: op('create', `Create one of ${slug}`, {
					security: signedIn,
					parameters: [publish, ...writing],
					requestBody: body(`${name}.Create`),
					responses: { ...failures, 201: answer('The draft', ref(name)) },
				}),
			};
		}

		paths[item] = {
			...paths[item],
			get: op('get', `Read ${single ? slug : `one of ${slug}`}`, {
				security: readSecurity,
				parameters: [...itemParameters, ...reading],
				responses: doc('The entry'),
			}),
			patch: op('update', `Change ${single ? slug : `one of ${slug}`}`, {
				security: signedIn,
				parameters: [...itemParameters, publish, ...writing],
				requestBody: body(`${name}.Patch`),
				responses: doc('The draft'),
			}),
			...(single
				? {}
				: {
						delete: op('delete', `Delete one of ${slug}`, {
							security: signedIn,
							parameters: [
								id,
								query('force', { type: 'string', enum: ['1'] }, 'Delete even while other entries point to it.'),
								...site,
							],
							responses: {
								...failures,
								204: answer('Deleted'),
								409: answer('Other entries point to it', ref('brace.Error')),
							},
						}),
					}),
		};
		for (const action of ['publish', 'unpublish']) {
			paths[`${item}/${action}`] = {
				post: op(action, `${action === 'publish' ? 'Publish' : 'Unpublish'} ${single ? slug : `one of ${slug}`}`, {
					security: signedIn,
					parameters: [...itemParameters, ...writing],
					responses: doc('The draft'),
				}),
			};
		}
		if (!single) {
			paths[`${item}/references`] = {
				get: op('references', `The entries that point to one of ${slug}`, {
					security: signedIn,
					parameters: [id, ...site],
					responses: {
						...failures,
						200: answer('Where it is used', object({ docs: array({ type: 'object' }), total: { type: 'integer' } })),
					},
				}),
			};
		}
		paths[`${item}/events`] = {
			get: op('events', `Changes to ${single ? slug : `one of ${slug}`}, as server-sent events`, {
				security: readSecurity,
				parameters: [...itemParameters, draft, ...language, ...site],
				responses: {
					...failures,
					200: { description: 'Events', content: { 'text/event-stream': { schema: string } } },
				},
			}),
		};
		if (!single) {
			paths[`${base}/events`] = {
				get: {
					operationId: `events_all_${slug}`,
					summary: `Changes to ${slug}, as server-sent events`,
					tags: [slug],
					security: readSecurity,
					parameters: [draft, ...language, ...site],
					responses: {
						...failures,
						200: { description: 'Events', content: { 'text/event-stream': { schema: string } } },
					},
				},
			};
		}
	}

	const plain = (path: string, operationId: string, summary: string, security = open, parameters: unknown[] = []) => {
		paths[path] = { get: { operationId, summary, security, parameters, responses: { 200: answer('OK') } } };
	};
	plain('/api/collections', 'collections', 'The content model');
	if (localization) plain('/api/locales', 'locales', 'The languages of the content', open, site);
	if (sites) plain('/api/sites', 'sites', 'The sites');
	plain('/api/media/{id}', 'media', 'One file’s details', open, [
		{ name: 'id', in: 'path', required: true, schema: string },
	]);
	if (config.flags !== undefined) {
		paths['/api/flags'] = {
			get: {
				operationId: 'flags',
				summary: 'The feature flags the caller may read: the public ones without a token',
				security: open,
				parameters: [
					...site,
					...(localization
						? [query('locale', { type: 'string', enum: localization.locales }, 'Default: the default locale.')]
						: []),
				],
				responses: {
					400: failures[400],
					200: answer(
						'Each flag’s value',
						object({ flags: { type: 'object', additionalProperties: true } }, ['flags']),
					),
				},
			},
		};
	}

	for (const { endpoint } of listEndpoints(config)) {
		const names = [...endpoint.path.matchAll(/:([A-Za-z_]\w*)/g)].map((m) => m[1]);
		const path = `/api${endpoint.path.replace(/:([A-Za-z_]\w*)(\{[^}]*\})?\??/g, '{$1}')}`;
		const method = endpoint.method.toLowerCase();
		paths[path] = {
			...paths[path],
			[method]: {
				operationId: `endpoint_${method}${endpoint.path.replace(/[^A-Za-z0-9]+/g, '_')}`,
				summary: `Custom endpoint ${endpoint.method} /api${endpoint.path}`,
				security: endpoint.access === 'public' ? open : signedIn,
				parameters: names.map((name) => ({ name, in: 'path', required: true, schema: string })),
				responses: { 200: answer('As the endpoint answers') },
			},
		};
	}

	return {
		openapi: '3.1.0',
		info: {
			title: 'brace-cms',
			version: createHash('sha256').update(JSON.stringify(collections)).digest('hex').slice(0, 8),
		},
		paths,
		components: { schemas, securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
	};
}
