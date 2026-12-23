import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { handleMcp, mcpTools } from './mcp.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'body', type: 'richText' },
			],
		},
		{ slug: 'settings', single: true, fields: [{ name: 'name', type: 'text' }] },
		{ slug: 'secrets', fields: [{ name: 'title', type: 'text' }] },
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let admin: string;
let writer: string;
let reader: string;
const request = async (
	method: string,
	path: string,
	token: string,
	body?: unknown,
	headers: Record<string, string> = {},
) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	return { status: res.status, body: text ? (JSON.parse(text) as any) : null };
};
const rpc = (token: string, method: string, params?: object) =>
	request('POST', '/api/mcp', token, { jsonrpc: '2.0', id: 1, method, params });
const call = async (token: string, name: string, args: object) => {
	const { result } = (await rpc(token, 'tools/call', { name, arguments: args })).body;
	return { isError: result.isError as boolean, value: result.content[0].text as string };
};

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	admin = (await request('POST', '/api/auth/setup', '', { email: 'admin@example.com', password: 'correct horse' })).body
		.token;
	const key = async (access: string) =>
		(await request('POST', '/api/keys', admin, { name: access, access, collections: ['posts', 'settings'] })).body
			.key as string;
	writer = await key('write');
	reader = await key('read');
});

describe('MCP', () => {
	it('refuses a list value with a comma, which the API would read as two', async () => {
		const list = (values: string[]) =>
			call(writer, 'list_entries', { collection: 'posts', where: { id: { in: values } } });
		expect((await list(['a,b'])).isError).toBe(true);
		expect((await list(['a', 'b'])).isError).toBe(false);
	});

	it('takes an API key and nothing else', async () => {
		expect((await rpc('', 'tools/list')).status).toBe(401);
		expect((await rpc(admin, 'tools/list')).status).toBe(401);
		expect((await request('GET', '/api/mcp', writer)).status).toBe(405);
		expect((await request('POST', '/api/mcp', writer, {}, { origin: 'https://evil.example' })).status).toBe(403);
	});

	it('answers the handshake of older clients', async () => {
		const init = await rpc(writer, 'initialize', {
			protocolVersion: '2025-06-18',
			capabilities: {},
			clientInfo: { name: 't', version: '1' },
		});
		expect(init.body.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
		const note = await request('POST', '/api/mcp', writer, { jsonrpc: '2.0', method: 'notifications/initialized' });
		expect([note.status, note.body]).toEqual([202, null]);
		expect((await rpc(writer, 'ping')).body.result).toEqual({});
		expect((await rpc(writer, 'nope')).body.error.code).toBe(-32601);
	});

	it('speaks the stateless revision, checking the headers against the body', async () => {
		const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
		const send = (method: string, headers: Record<string, string>, params: object = {}, version = '2026-07-28') =>
			request(
				'POST',
				'/api/mcp',
				writer,
				{
					jsonrpc: '2.0',
					id: 1,
					method,
					params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': version } },
				},
				headers,
			);
		const headers = (method: string) => ({
			'mcp-protocol-version': meta['io.modelcontextprotocol/protocolVersion'],
			'mcp-method': method,
		});
		const found = await send('server/discover', headers('server/discover'));
		expect(found.body.result).toMatchObject({
			resultType: 'complete',
			supportedVersions: expect.arrayContaining(['2026-07-28']),
		});
		expect((await send('tools/list', headers('tools/list'))).body.result).toMatchObject({
			resultType: 'complete',
			cacheScope: 'private',
		});
		const wrong = await send('tools/list', headers('tools/call'));
		expect([wrong.status, wrong.body.error.code]).toEqual([400, -32020]);
		const named = await send(
			'tools/call',
			{ ...headers('tools/call'), 'mcp-name': 'get_entry' },
			{ name: 'list_entries', arguments: {} },
		);
		expect(named.body.error.code).toBe(-32020);
		const old = await send('tools/list', headers('tools/list'), {}, '1900-01-01');
		expect([old.status, old.body.error.code]).toEqual([400, -32022]);
		const missing = await send('nope', headers('nope'));
		expect([missing.status, missing.body.error.code]).toEqual([404, -32601]);
	});

	it('offers the tools the key allows', async () => {
		const tools = async (token: string) => (await rpc(token, 'tools/list')).body.result.tools;
		expect((await tools(reader)).map((t: any) => t.name)).toEqual([
			'describe_collection',
			'get_entry',
			'list_entries',
			'search_entries',
		]);
		const all = await tools(writer);
		expect(all.map((t: any) => t.name)).toEqual([
			'describe_collection',
			'get_entry',
			'list_entries',
			'search_entries',
			'create_draft',
			'update_draft',
			'publish_entry',
		]);
		const create = all.find((t: any) => t.name === 'create_draft').inputSchema;
		expect(create.properties.collection.enum).toEqual(['posts']);
		expect(Object.keys(create.$defs)).toContain('brace.RichText');
		expect(JSON.stringify(create)).not.toContain('#/components');
		const denied = await rpc(reader, 'tools/call', {
			name: 'create_draft',
			arguments: { collection: 'posts', data: {} },
		});
		expect(denied.body.error.code).toBe(-32602);
	});

	it('writes drafts, and publishes when asked', async () => {
		const made = await call(writer, 'create_draft', { collection: 'posts', data: { title: 'From MCP' } });
		const { id } = JSON.parse(made.value);
		expect(made.isError).toBe(false);
		expect(JSON.parse((await call(reader, 'list_entries', { collection: 'posts' })).value).total).toBe(0);
		await call(writer, 'update_draft', { collection: 'posts', id, data: { title: 'Changed' } });
		await call(writer, 'publish_entry', { collection: 'posts', id });
		expect(JSON.parse((await call(reader, 'get_entry', { collection: 'posts', id })).value).title).toBe('Changed');
		const listed = await call(writer, 'list_entries', {
			collection: 'posts',
			draft: true,
			where: { title: { contains: 'Chang' } },
		});
		expect(JSON.parse(listed.value).total).toBe(1);
		expect(
			JSON.parse((await call(writer, 'search_entries', { collection: 'posts', query: 'Changed', draft: true })).value)
				.total,
		).toBe(1);
		await call(writer, 'update_draft', { collection: 'settings', data: { name: 'Site' } });
		expect(JSON.parse((await call(writer, 'get_entry', { collection: 'settings', draft: true })).value).name).toBe(
			'Site',
		);
		const log = (await request('GET', '/api/audit?limit=100', admin)).body.docs;
		expect(log.filter((r: any) => r.action.includes('mcp'))).toEqual([]);
	});

	it('filters with the operators of the API, and a bare value means eq', async () => {
		await call(writer, 'create_draft', { collection: 'posts', data: { title: 'One' } });
		await call(writer, 'create_draft', { collection: 'posts', data: { title: 'Two' } });
		const total = async (where: object) =>
			JSON.parse((await call(writer, 'list_entries', { collection: 'posts', draft: true, where })).value).total;
		expect(await total({ title: { eq: 'One' } })).toBe(1);
		expect(await total({ title: 'Two' })).toBe(1);
		expect(await total({ title: { in: ['One', 'Two'] } })).toBe(2);
		const tools = (await rpc(writer, 'tools/list')).body.result.tools;
		const list = tools.find((t: any) => t.name === 'list_entries');
		expect(list.inputSchema.properties.where.description).not.toContain('equals');
	});

	it('describes the collections the key may read, without fields that have read rules', async () => {
		const { value, isError } = await call(reader, 'describe_collection', {});
		expect(isError).toBe(false);
		const described = JSON.parse(value);
		expect(described.map((c: any) => c.slug)).toEqual(['posts', 'settings']);
		expect(described[0].fields).toEqual([
			{ name: 'title', type: 'text', required: true },
			{ name: 'body', type: 'richText' },
		]);
		expect((await call(reader, 'describe_collection', { collection: 'secrets' })).isError).toBe(true);
		expect((await call(reader, 'describe_collection', { collection: 'posts', extra: 1 })).isError).toBe(true);
	});

	it('leaves fields with read rules out of the description', async () => {
		const guarded = defineConfig({
			collections: [
				{
					slug: 'posts',
					fields: [
						{ name: 'title', type: 'text' },
						{ name: 'note', type: 'text', access: { read: () => false } },
						{ name: 'kind', type: 'select', options: [{ value: 'a' }, { value: 'b' }] },
					],
				},
			],
		});
		const names = mcpTools(guarded, { readable: guarded.collections, writable: [] }).map((t) => t.name);
		expect(names).toContain('describe_collection');
		const reply = await handleMcp(
			guarded,
			{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'describe_collection', arguments: {} } },
			new Headers(),
			{
				readable: guarded.collections,
				writable: [],
				api: async () => new Response('{}'),
			},
		);
		const text = (reply.body as any).result.content[0].text as string;
		expect(text).not.toContain('note');
		expect(JSON.parse(text)[0].fields[1]).toEqual({ name: 'kind', type: 'select', options: ['a', 'b'] });
	});

	it('passes select, depth and paging on', async () => {
		await call(writer, 'create_draft', { collection: 'posts', data: { title: 'One', body: null } });
		const listed = await call(writer, 'list_entries', {
			collection: 'posts',
			draft: true,
			select: ['title'],
			depth: 1,
			limit: 1,
		});
		expect(listed.isError).toBe(false);
		const doc = JSON.parse(listed.value).docs[0];
		expect(Object.keys(doc).sort()).toEqual(['id', 'title']);
		const found = await call(writer, 'search_entries', {
			collection: 'posts',
			query: 'One',
			draft: true,
			limit: 1,
			page: 1,
			select: ['title'],
		});
		expect(JSON.parse(found.value).total).toBe(1);
	});

	it('reports mistakes to the assistant', async () => {
		for (const [name, args] of [
			['get_entry', { collection: 'secrets', id: 'x' }],
			['get_entry', { collection: 'posts' }],
			['get_entry', { collection: 'posts', id: '../settings' }],
			['get_entry', { collection: 'posts', id: 'events' }],
			['get_entry', { collection: 'posts', id: 'access' }],
			['get_entry', { collection: 'posts', id: 'versions' }],
			['update_draft', { collection: 'posts', id: 'bulk', data: { title: 'T' } }],
			['publish_entry', { collection: 'posts', id: 'schedule' }],
			['create_draft', { collection: 'posts', data: {} }],
			['create_draft', { collection: 'posts', data: { title: 'T' }, publish: true }],
		] as const) {
			expect((await call(writer, name, args)).isError, JSON.stringify(args)).toBe(true);
		}
	});
});
