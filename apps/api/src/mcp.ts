// An MCP server at /api/mcp (Streamable HTTP), so AI assistants can read and edit content. It only
// translates: every tool call is an API request with the caller's key, so scopes and rules apply.
// Speaks the stateless revision (2026-07-28) and the ones that start with `initialize`.
import type { Collection, Config } from '@brace-cms/schema';
import { generateOpenApi } from './openapi.ts';
import { typeName } from './typegen.ts';

const current = '2026-07-28';
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26'];
const metaKey = 'io.modelcontextprotocol/protocolVersion';
const serverInfo = { name: 'brace-cms', version: '1.0.0' };
const capabilities = { tools: {} };

type Schema = Record<string, unknown>;
type Tool = { name: string; description: string; inputSchema: Schema };

export type McpCaller = {
	/** The collections the key may read, and those it may write. */
	readable: Collection[];
	writable: Collection[];
	/** An API request with the caller's credentials. */
	api: (method: string, path: string, body?: unknown) => Promise<Response>;
};

export type McpReply = { status: 200 | 202 | 400 | 404; body?: Record<string, unknown> };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The schemas the named ones refer to, with themselves, rewritten to live under `$defs`. */
function defsOf(schemas: Record<string, unknown>, names: string[]) {
	const defs: Record<string, unknown> = {};
	const add = (name: string) => {
		if (name in defs || !(name in schemas)) return;
		const text = JSON.stringify(schemas[name]).replace(
			/#\/components\/schemas\/([\w.-]+)/g,
			(_, other: string) => `#/$defs/${other}`,
		);
		defs[name] = JSON.parse(text);
		for (const [, other] of text.matchAll(/#\/\$defs\/([\w.-]+)/g)) add(other);
	};
	names.forEach(add);
	return defs;
}

/** The tools the caller can use: a key that can't write gets only those that read. */
export function mcpTools(config: Config, { readable, writable }: Pick<McpCaller, 'readable' | 'writable'>): Tool[] {
	const string = { type: 'string' };
	const object = (properties: Schema, required: string[], extra: Schema = {}) => ({
		type: 'object',
		properties,
		required,
		additionalProperties: false,
		...extra,
	});
	const oneOf = (list: Collection[]) => ({ type: 'string', enum: list.map((c) => c.slug) });
	const locale = config.localization ? { locale: { type: 'string', enum: config.localization.locales } } : {};
	const draft = {
		draft: { type: 'boolean', description: 'Read drafts rather than what is published. Needs a key that can write.' },
	};
	const shape = {
		select: {
			type: 'array',
			items: string,
			description: 'Only these fields (and the id). Leave it out for whole entries; naming fields saves tokens.',
		},
		depth: {
			type: 'integer',
			minimum: 1,
			maximum: 3,
			description: 'Fill in related entries and uploads, this many levels. Default: they stay ids.',
		},
	};
	const lists = readable.filter((c) => !c.single);
	const tools: Tool[] = [];
	if (readable.length) {
		tools.push(
			{
				name: 'describe_collection',
				description:
					'The fields of a collection: name, type, required, select options and relation targets. Call it before list_entries or search_entries, to know what to filter, sort and select on. Leave out the collection for all of them. Fields the key may not read are left out.',
				inputSchema: object({ collection: oneOf(readable) }, []),
			},
			{
				name: 'get_entry',
				description: 'Read one entry. Leave out the id for a collection that has a single entry.',
				inputSchema: object({ collection: oneOf(readable), id: string, ...shape, ...draft, ...locale }, ['collection']),
			},
		);
	}
	if (lists.length) {
		tools.push(
			{
				name: 'list_entries',
				description: 'List the entries of a collection, a page at a time.',
				inputSchema: object(
					{
						collection: oneOf(lists),
						limit: { type: 'integer', minimum: 1, maximum: 100 },
						page: { type: 'integer', minimum: 1 },
						sort: {
							type: 'string',
							description: 'A field name or createdAt, updatedAt, publishedAt; "-" before it for descending.',
						},
						where: {
							type: 'object',
							description:
								'Filters as { field: { operator: value } }; a bare value means eq. Operators: eq, ne, in, nin (a list), lt, lte, gt, gte, contains, exists (true or false). Which apply depends on the field type; describe_collection lists the fields.',
						},
						...shape,
						...draft,
						...locale,
					},
					['collection'],
				),
			},
			{
				name: 'search_entries',
				description: 'Full-text search in a collection, best matches first.',
				inputSchema: object(
					{
						collection: oneOf(lists),
						query: string,
						limit: { type: 'integer', minimum: 1, maximum: 100 },
						page: { type: 'integer', minimum: 1 },
						...shape,
						...draft,
						...locale,
					},
					['collection', 'query'],
				),
			},
		);
	}
	if (!writable.length) return tools;
	const schemas = (generateOpenApi(config, writable).components as { schemas: Record<string, unknown> }).schemas;
	const data = (list: Collection[], kind: 'Create' | 'Patch') => {
		const names = list.map((c) => `${typeName(c.slug)}.${kind}`);
		return {
			schema: {
				type: 'object',
				description: 'The fields, as the schema of the chosen collection has them.',
				anyOf: names.map((n) => ({ $ref: `#/$defs/${n}` })),
			},
			defs: { $defs: defsOf(schemas, names) },
		};
	};
	const creatable = writable.filter((c) => !c.single);
	if (creatable.length) {
		const { schema, defs } = data(creatable, 'Create');
		tools.push({
			name: 'create_draft',
			description: 'Create an entry as a draft. It is not published.',
			inputSchema: object({ collection: oneOf(creatable), data: schema, ...locale }, ['collection', 'data'], defs),
		});
	}
	const { schema, defs } = data(writable, 'Patch');
	tools.push(
		{
			name: 'update_draft',
			description:
				'Change fields of the draft of an entry. What is published stays as it is. Leave out the id for a single entry.',
			inputSchema: object(
				{ collection: oneOf(writable), id: string, data: schema, ...locale },
				['collection', 'data'],
				defs,
			),
		},
		{
			name: 'publish_entry',
			description: 'Publish the draft of an entry, so it goes live. Leave out the id for a single entry.',
			inputSchema: object({ collection: oneOf(writable), id: string }, ['collection']),
		},
	);
	return tools;
}

/**
 * What an assistant needs to build a query: the top-level fields, without those that have a read rule (a rule depends
 * on the entry, so `where`, `sort` and `search` refuse them too). Every entry also has id, createdAt, updatedAt and
 * publishedAt.
 */
function describe(collection: Collection) {
	return {
		slug: collection.slug,
		single: collection.single || undefined,
		useAsTitle: collection.useAsTitle,
		fields: collection.fields
			.filter((field) => !field.access?.read)
			.map((field) => ({
				name: field.name,
				type: field.type,
				required: field.required || undefined,
				unique: field.unique || undefined,
				localized: field.localized || undefined,
				options: field.type === 'select' ? field.options.map((option) => option.value) : undefined,
				to: field.type === 'relation' ? field.to : undefined,
				many: field.type === 'relation' ? field.many || undefined : undefined,
			})),
	};
}

/** Static sub-routes under `/api/:collection/...` that must not be reached by passing them as an entry id. */
const reservedIds = new Set([
	'publish',
	'unpublish',
	'translate',
	'preview',
	'schedule',
	'translations',
	'tags',
	'events',
	'versions',
	'bulk',
	'stage',
	'access',
]);

/** The API request that does what a tool call asks, or what is wrong with its arguments. */
function requestFor(
	tool: Tool,
	args: Record<string, unknown>,
	collections: Collection[],
): { method: string; path: string; body?: unknown } | string {
	const properties = tool.inputSchema.properties as Record<string, { enum?: string[] }>;
	const unknown = Object.keys(args).filter((key) => !(key in properties));
	if (unknown.length) return `Unknown argument: ${unknown.join(', ')}`;
	const missing = (tool.inputSchema.required as string[]).filter((key) => args[key] === undefined);
	if (missing.length) return `Missing argument: ${missing.join(', ')}`;
	const slug = args.collection as string;
	if (!properties.collection.enum!.includes(slug))
		return `collection must be one of: ${properties.collection.enum!.join(', ')}`;
	const single = collections.find((c) => c.slug === slug)!.single;
	const { id } = args;
	// the id goes into the path
	if (
		id !== undefined &&
		(typeof id !== 'string' || !/^[\w.:-]{1,200}$/.test(id) || id === '.' || id === '..' || reservedIds.has(id))
	) {
		return 'That is not an id';
	}
	const needsId = ['get_entry', 'update_draft', 'publish_entry'].includes(tool.name);
	if (needsId && !single && id === undefined) return 'Missing argument: id';
	const entry = single ? `/api/${slug}` : `/api/${slug}/${encodeURIComponent(id as string)}`;
	const query = new URLSearchParams();
	if (args.locale !== undefined) query.set('locale', String(args.locale));
	if (args.draft === true) query.set('draft', '1');
	for (const key of ['limit', 'page', 'sort', 'depth']) if (args[key] !== undefined) query.set(key, String(args[key]));
	if (Array.isArray(args.select)) query.set('select', args.select.join(','));
	const read = (path: string) => ({ method: 'GET', path: `${path}?${query}` });
	switch (tool.name) {
		case 'get_entry':
			return read(entry);
		case 'list_entries': {
			if (isObject(args.where)) {
				for (const [field, filter] of Object.entries(args.where)) {
					for (const [operator, value] of Object.entries(isObject(filter) ? filter : { eq: filter })) {
						// the API splits a list on commas, so such a value would be searched for as two
						if (
							(operator === 'in' || operator === 'nin') &&
							Array.isArray(value) &&
							value.some((v) => String(v).includes(','))
						)
							return `where.${field}.${operator}: a value in a list can't contain a comma`;
						query.append(`where[${field}][${operator}]`, Array.isArray(value) ? value.join(',') : String(value));
					}
				}
			}
			return read(`/api/${slug}`);
		}
		case 'search_entries':
			query.set('search', String(args.query));
			return read(`/api/${slug}`);
		case 'create_draft':
			return { method: 'POST', path: `/api/${slug}?${query}`, body: args.data };
		case 'update_draft':
			return { method: 'PATCH', path: `${entry}?${query}`, body: args.data };
		default:
			return { method: 'POST', path: `${entry}/publish` };
	}
}

/** Answers one JSON-RPC message. */
export async function handleMcp(
	config: Config,
	message: unknown,
	headers: Headers,
	caller: McpCaller,
): Promise<McpReply> {
	const fail = (status: McpReply['status'], code: number, text: string, data?: unknown): McpReply => ({
		status,
		body: {
			jsonrpc: '2.0',
			id: isObject(message) ? (message.id ?? null) : null,
			error: { code, message: text, ...(data ? { data } : {}) },
		},
	});
	if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string')
		return fail(400, -32600, 'Not a JSON-RPC request');
	const { method } = message;
	// notifications need no answer
	if (message.id === undefined) return { status: 202 };
	const params = isObject(message.params) ? message.params : {};
	const meta = isObject(params._meta) ? params._meta : {};
	const asked = meta[metaKey] ?? headers.get('mcp-protocol-version') ?? undefined;
	const modern = meta[metaKey] !== undefined || asked === current;

	if (modern && method !== 'initialize') {
		if (asked !== current)
			return fail(400, -32022, 'Unsupported protocol version', { supported: [current, ...legacy], requested: asked });
		// the headers repeat the body, so that what is in front of the server can trust them
		const encoded = headers.get('mcp-name');
		const named = encoded?.match(/^=\?base64\?(.*)\?=$/);
		const name = named ? Buffer.from(named[1], 'base64').toString('utf8') : encoded;
		if (
			headers.get('mcp-protocol-version') !== meta[metaKey] ||
			headers.get('mcp-method') !== method ||
			(method === 'tools/call' && name !== params.name)
		) {
			return fail(400, -32020, 'Header mismatch: the request headers do not match the body');
		}
	}

	const answer = (result: Record<string, unknown>): McpReply => ({
		status: 200,
		body: { jsonrpc: '2.0', id: message.id, result: modern ? { resultType: 'complete', ...result } : result },
	});
	// what the tools are depends on the key, so no cache may share them
	const caching = modern ? { ttlMs: 60_000, cacheScope: 'private' } : {};

	if (method === 'initialize' && !modern) {
		const version = legacy.includes(params.protocolVersion as string) ? (params.protocolVersion as string) : legacy[0];
		return answer({ protocolVersion: version, capabilities, serverInfo });
	}
	if (method === 'ping' && !modern) return answer({});
	if (method === 'server/discover' && modern) {
		return answer({
			supportedVersions: [current, ...legacy],
			capabilities,
			_meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
			...caching,
		});
	}
	if (method === 'tools/list') return answer({ tools: mcpTools(config, caller), ...caching });
	if (method === 'tools/call') {
		const tool = mcpTools(config, caller).find((t) => t.name === params.name);
		if (!tool) return fail(200, -32602, `Unknown tool: ${params.name}`);
		const args = isObject(params.arguments) ? params.arguments : {};
		const done = (text: string, isError: boolean) => answer({ content: [{ type: 'text', text }], isError });
		if (tool.name === 'describe_collection') {
			const unknown = Object.keys(args).filter((key) => key !== 'collection');
			if (unknown.length) return done(`Unknown argument: ${unknown.join(', ')}`, true);
			const slugs = caller.readable.map((c) => c.slug);
			if (args.collection !== undefined && !slugs.includes(args.collection as string))
				return done(`collection must be one of: ${slugs.join(', ')}`, true);
			const listed = caller.readable.filter((c) => args.collection === undefined || c.slug === args.collection);
			return done(JSON.stringify(listed.map(describe)), false);
		}
		const request = requestFor(tool, args, [...caller.readable, ...caller.writable]);
		if (typeof request === 'string') return done(request, true);
		const res = await caller.api(request.method, request.path, request.body);
		return done(await res.text(), !res.ok);
	}
	return fail(modern ? 404 : 200, -32601, 'Method not found');
}
