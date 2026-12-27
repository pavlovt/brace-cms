import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, ordersCollection, productFields } from '@brace-cms/schema';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

// A guard for the rule in AGENTS.md: a field with `access.read` reaches nobody who fails the rule, through
// any way of reading. Add every new read path (query parameter, endpoint, export) to `paths`.

const SECRET = 'zq-secret-value';
// the amount of a money field with a read rule; digits that no id, date or count in a response has
const BUDGET = 7391846;

const config = defineConfig({
	collections: [
		{
			slug: 'vault',
			useAsTitle: 'name',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'secret', type: 'text', access: { read: ({ user }) => user !== null } },
				{ name: 'budget', type: 'money', access: { read: ({ user }) => user !== null } },
			],
		},
		{
			slug: 'notes',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'vault', type: 'relation', to: 'vault' },
			],
		},
		{
			slug: 'letters',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'box', type: 'relation', to: 'vault', access: { read: ({ user }) => user !== null } },
			],
		},
		{
			slug: 'shots',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'photo', type: 'upload', access: { read: ({ user }) => user !== null } },
			],
		},
		{
			slug: 'diary',
			useAsTitle: 'title',
			access: { read: ({ user }) => user !== null },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'photo', type: 'upload' },
			],
		},
	],
});

const db = openDb(':memory:');
// the queries made while `watching`, with the values bound to them
const queries: string[] = [];
let watching = false;
const prepare = db.prepare.bind(db);
db.prepare = (sql: string) => {
	const statement = prepare(sql);
	for (const method of ['get', 'all'] as const) {
		const original = statement[method].bind(statement);
		(statement[method] as unknown) = (...args: unknown[]) => {
			if (watching) queries.push(`${sql} ${JSON.stringify(args)}`);
			return (original as (...a: unknown[]) => unknown)(...args);
		};
	}
	return statement;
};
const uploadsDir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
afterAll(() => rmSync(uploadsDir, { recursive: true, force: true }));
const app = await createApp({ config, db, uploadsDir });
const send = (method: string, path: string, body?: unknown, token?: string) =>
	app.request(path, {
		method,
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});

let token: string;
let vaultId: string;
let letterId: string;

beforeAll(async () => {
	token = (
		(await (
			await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })
		).json()) as { token: string }
	).token;
	const made = async (slug: string, body: unknown) =>
		((await (await send('POST', `/api/${slug}?publish=1`, body, token)).json()) as { id: string }).id;
	vaultId = await made('vault', { name: 'v', secret: SECRET, budget: { amount: BUDGET, currency: 'EUR' } });
	// a second entry, so that `limit=1` has a next page and so a cursor
	await made('vault', { name: 'w', secret: `${SECRET}-2`, budget: { amount: BUDGET + 1, currency: 'EUR' } });
	await made('notes', { title: 'n', vault: vaultId });
	letterId = await made('letters', { title: 'l', box: vaultId });
});

describe('a field with access.read', () => {
	// a path that returns 400 or 404 is fine; only a body that contains the value is a leak
	const paths = [
		'/api/vault',
		'/api/vault/:id',
		'/api/vault/:id?draft=1',
		'/api/vault?select=name,secret',
		`/api/vault?where[secret][eq]=${SECRET}`,
		'/api/vault?where[secret][contains]=zq',
		'/api/vault?sort=secret&limit=1',
		'/api/vault?sort=-secret&limit=1',
		`/api/vault?q=${SECRET}`,
		'/api/notes?depth=1',
		'/api/notes?depth=3&draft=1',
		'/api/vault/:id/versions',
		'/api/vault/versions',
	];

	it('is returned to a reader who passes the rule', async () => {
		const res = await send('GET', `/api/vault/${vaultId}`, undefined, token);
		expect(JSON.stringify(await res.json())).toContain(SECRET);
	});

	it.each(paths)('does not reach an anonymous reader through %s', async (template) => {
		const path = template.replace(':id', vaultId);
		const res = await send('GET', path);
		const body = await res.text();
		expect(body, `${path} (${res.status})`).not.toContain(SECRET);
		// a value taken from the cursor is also a leak
		const next = (() => {
			try {
				return (JSON.parse(body) as { next?: string }).next;
			} catch {
				return undefined;
			}
		})();
		if (next) expect(Buffer.from(next, 'base64url').toString(), `${path} cursor`).not.toContain(SECRET);
	});
});

describe('a field with access.read through the MCP server', () => {
	it('reaches no assistant, in a tool call or in the description of the fields', async () => {
		const made = await send(
			'POST',
			'/api/keys',
			{ name: 'mcp', access: 'read', collections: ['vault', 'notes'] },
			token,
		);
		const key = ((await made.json()) as { key: string }).key;
		const call = async (name: string, args: object) => {
			const res = await send(
				'POST',
				'/api/mcp',
				{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
				key,
			);
			return res.text();
		};
		const calls: [string, object][] = [
			['describe_collection', {}],
			['describe_collection', { collection: 'vault' }],
			['get_entry', { collection: 'vault', id: vaultId }],
			['list_entries', { collection: 'vault' }],
			['list_entries', { collection: 'vault', select: ['name', 'secret'] }],
			['list_entries', { collection: 'vault', where: { secret: SECRET } }],
			['list_entries', { collection: 'vault', where: { secret: { contains: 'zq' } } }],
			['list_entries', { collection: 'vault', sort: 'secret', limit: 1 }],
			['list_entries', { collection: 'notes', depth: 3 }],
			['search_entries', { collection: 'vault', query: SECRET }],
		];
		for (const [name, args] of calls) {
			const text = await call(name, args);
			expect(text, `${name} ${JSON.stringify(args)}`).not.toContain(SECRET);
			expect(text, `${name} ${JSON.stringify(args)}`).not.toContain(String(BUDGET));
		}
		const described = await call('describe_collection', { collection: 'vault' });
		expect(described).toContain('name');
		expect(described).not.toContain('secret');
		expect(described).not.toContain('budget');
	});
});

describe('a money field with access.read', () => {
	// the amount and the currency are filtered and sorted on as budget.amount and budget.currency: a refusal, never a match
	const paths = [
		'/api/vault',
		'/api/vault/:id',
		'/api/vault/:id?draft=1',
		'/api/vault?select=name,budget',
		`/api/vault?where[budget.amount][eq]=${BUDGET}`,
		`/api/vault?where[budget.amount][gte]=${BUDGET}`,
		`/api/vault?where[budget.amount][in]=${BUDGET},${BUDGET + 1}`,
		'/api/vault?where[budget.currency][eq]=EUR',
		'/api/vault?where[budget][exists]=true',
		'/api/vault?sort=budget.amount&limit=1',
		'/api/vault?sort=-budget.amount&limit=1',
		'/api/vault?sort=budget&limit=1',
		'/api/vault?sort=-budget.currency&limit=1',
		'/api/vault/:id/versions',
		'/api/vault/versions',
	];

	it('is returned to a reader who passes the rule, and can be filtered on by no one', async () => {
		const res = await send('GET', `/api/vault/${vaultId}`, undefined, token);
		expect(JSON.stringify(await res.json())).toContain(String(BUDGET));
		for (const query of [`where[budget.amount][eq]=${BUDGET}`, 'sort=budget.amount', 'sort=budget']) {
			expect((await send('GET', `/api/vault?${query}`, undefined, token)).status, query).toBe(400);
		}
	});

	it.each(paths)('does not reach an anonymous reader through %s', async (template) => {
		const path = template.replace(':id', vaultId);
		const res = await send('GET', path);
		const body = await res.text();
		expect(body, `${path} (${res.status})`).not.toContain(String(BUDGET));
		expect(body, path).not.toContain(String(BUDGET + 1));
		if (path.includes('where[') || path.includes('sort=')) expect(res.status, path).toBe(400);
		const next = (() => {
			try {
				return (JSON.parse(body) as { next?: string }).next;
			} catch {
				return undefined;
			}
		})();
		if (next) expect(Buffer.from(next, 'base64url').toString(), `${path} cursor`).not.toContain(String(BUDGET));
	});
});

describe('a relation field with access.read', () => {
	it.each([
		'/api/letters?depth=3',
		'/api/letters/:id?depth=3',
		'/api/letters?depth=2&sort=title',
		'/api/letters?select=box&depth=1',
	])('is not loaded for a reader who fails the rule, through %s', async (template) => {
		queries.length = 0;
		watching = true;
		const res = await send('GET', template.replace(':id', letterId));
		watching = false;
		const body = await res.text();
		expect(res.status).toBe(200);
		expect(body).not.toContain(vaultId);
		expect(body).not.toContain('"name":"v"');
		// the entry it points to is never looked up
		expect(queries.filter((q) => q.includes(vaultId))).toEqual([]);
	});

	it('is filled in for a reader who passes the rule', async () => {
		const res = await send('GET', `/api/letters/${letterId}?depth=1`, undefined, token);
		expect(await res.json()).toMatchObject({ box: { id: vaultId, name: 'v' } });
	});
});

describe('a file used by entries that the caller may not read', () => {
	// Refusing to delete a file says which entries use it: only the ones the caller may read, with the fields it may read
	const HIDDEN = 'zq-hidden-title';

	it('is refused without naming them, and with them for a reader who may see them', async () => {
		const form = new FormData();
		form.set('file', new File([new Uint8Array(Buffer.from('%PDF-1.7'))], 'doc.pdf', { type: 'application/pdf' }));
		const file = (await (
			await app.request('/api/media', { method: 'POST', body: form, headers: { authorization: `Bearer ${token}` } })
		).json()) as { id: string };
		const made = async (slug: string, title: string) =>
			((await (await send('POST', `/api/${slug}`, { title, photo: file.id }, token)).json()) as { id: string }).id;
		const shot = await made('shots', `${HIDDEN}-shot`);
		const entry = await made('diary', `${HIDDEN}-diary`);
		const key = (
			(await (await send('POST', '/api/keys', { name: 'writer', access: 'write' }, token)).json()) as { key: string }
		).key;

		// a key fails both rules: the diary's read rule, and the rule of the field that holds the file in the shots
		const refused = await send('DELETE', `/api/media/${file.id}`, undefined, key);
		const body = await refused.text();
		expect(refused.status).toBe(409);
		expect(body).not.toContain(HIDDEN);
		expect(body).not.toContain(shot);
		expect(body).not.toContain(entry);
		expect(JSON.parse(body)).toMatchObject({ total: 2, docs: [] });

		const seen = await send('DELETE', `/api/media/${file.id}`, undefined, token);
		expect(seen.status).toBe(409);
		const { docs } = (await seen.json()) as { docs: { collection: string; id: string; title: string }[] };
		expect(docs.map((d) => [d.collection, d.id, d.title]).sort()).toEqual(
			[
				['diary', entry, `${HIDDEN}-diary`],
				['shots', shot, `${HIDDEN}-shot`],
			].sort(),
		);
	});
});

describe('a field with access.read in a webhook payload', () => {
	// webhooks belong to no reader, so a field that any rule guards stays out of what they send
	it("is left out of entry.publish, and of an automation's webhook", async () => {
		const bodies: string[] = [];
		const webhookFetch = (async (_url: string, init: RequestInit) => {
			bodies.push(String(init.body));
			return new Response(null, { status: 200 });
		}) as unknown as typeof fetch;
		const mails: string[] = [];
		const hooked = await createApp({
			config: defineConfig({
				...config,
				email: { from: 'cms@example.com', smtp: { host: 'mail.example.com' } },
				automationTargets: { hosts: ['example.com'], emails: ['boss@example.com'] },
				automations: [
					{
						name: 'tell',
						as: 'editor',
						on: { event: 'entry.published', collection: 'vault' },
						do: [
							{ webhook: { url: 'https://example.com/auto' } },
							{
								email: { to: 'boss@example.com', subject: '{{entry.secret}}', text: '{{entry.name}} {{entry.secret}}' },
							},
						],
					},
				],
			}),
			db: openDb(':memory:'),
			webhookFetch,
			sendEmail: async (_, message) => void mails.push(`${message.subject}\n${message.text}`),
		});
		const call = (method: string, path: string, body?: unknown, bearer?: string) =>
			hooked.request(path, {
				method,
				headers: {
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const admin = (
			(await (
				await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })
			).json()) as { token: string }
		).token;
		await call(
			'POST',
			'/api/webhooks',
			{ name: 'Site', url: 'https://example.com/hook', events: ['entry.publish'] },
			admin,
		);
		const res = await call('POST', '/api/vault?publish=1', { name: 'visible-name', secret: SECRET }, admin);
		expect(res.status).toBe(201);
		await vi.waitFor(() => {
			expect(bodies.some((b) => b.includes('"automation"'))).toBe(true);
			expect(bodies.some((b) => b.includes('visible-name'))).toBe(true);
		});
		expect(bodies.some((b) => b.includes('"automation"'))).toBe(true);
		expect(bodies.some((b) => b.includes('visible-name'))).toBe(true);
		for (const body of bodies) expect(body).not.toContain(SECRET);
		await vi.waitFor(() => expect(mails).toHaveLength(1));
		expect(mails[0]).toContain('visible-name');
		expect(mails[0]).not.toContain(SECRET);
	});
});

describe('a collection with access.read in a webhook payload', () => {
	// a webhook belongs to no reader, so an entry of a collection that a read rule guards is sent without its fields,
	// as is an order of the shop, whatever rules its collection has; a public collection's entry is sent whole
	it("sends no entry for it, in entry.publish or an automation's webhook, and the whole entry of a public one", async () => {
		const bodies: string[] = [];
		const webhookFetch = (async (_url: string, init: RequestInit) => {
			bodies.push(String(init.body));
			return new Response(null, { status: 200 });
		}) as unknown as typeof fetch;
		const mails: string[] = [];
		const openOrders = ordersCollection({ currency: 'EUR', access: { read: undefined } });
		const hooked = await createApp({
			config: defineConfig({
				...config,
				collections: [
					...config.collections,
					{
						slug: 'products',
						useAsTitle: 'title',
						access: { read: 'public' },
						fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR' })],
					},
					openOrders,
				],
				shop: {
					products: 'products',
					orders: 'orders',
					currency: 'EUR',
					successUrl: 'https://shop.example/thanks',
					cancelUrl: 'https://shop.example/cart',
				},
				email: { from: 'cms@example.com', smtp: { host: 'mail.example.com' } },
				automationTargets: { hosts: ['example.com'], emails: ['boss@example.com'] },
				automations: [
					{
						name: 'tell',
						as: 'editor',
						on: { event: 'entry.published', collection: 'diary' },
						do: [
							{ webhook: { url: 'https://example.com/auto' } },
							{ email: { to: 'boss@example.com', subject: 'diary', text: 'title={{entry.title}}' } },
						],
					},
				],
			}),
			db: openDb(':memory:'),
			env: { STRIPE_SECRET_KEY: 'sk_test_zq-field-access', STRIPE_WEBHOOK_SECRET: 'whsec_zq-field-access' },
			webhookFetch,
			sendEmail: async (_, message) => void mails.push(message.text),
		});
		const call = (method: string, path: string, body?: unknown, bearer?: string) =>
			hooked.request(path, {
				method,
				headers: {
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const admin = (
			(await (
				await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })
			).json()) as { token: string }
		).token;
		await call(
			'POST',
			'/api/webhooks',
			{ name: 'Site', url: 'https://example.com/hook', events: ['entry.publish'] },
			admin,
		);
		const made = async (slug: string, body: unknown) => {
			const res = await call('POST', `/api/${slug}?publish=1`, body, admin);
			expect(res.status, slug).toBe(201);
			return ((await res.json()) as { id: string }).id;
		};
		const diary = await made('diary', { title: SECRET });
		const order = await made('orders', {
			state: 'paid',
			checkout: 'cs_by_hand',
			email: `${SECRET}@example.test`,
			lines: [],
			total: { amount: BUDGET, currency: 'EUR' },
			refunded: { amount: 0, currency: 'EUR' },
		});
		const note = await made('notes', { title: 'public-title' });
		await vi.waitFor(() => expect(bodies.length).toBeGreaterThanOrEqual(4));
		const sent = bodies.map((b) => JSON.parse(b) as Record<string, unknown>);
		expect(sent.find((b) => b.collection === 'diary' && b.event === 'entry.publish')).toMatchObject({
			id: diary,
			entry: null,
		});
		expect(sent.find((b) => b.automation === 'tell')).toMatchObject({ id: diary, entry: null });
		expect(sent.find((b) => b.collection === 'orders')).toMatchObject({ id: order, entry: null });
		expect(sent.find((b) => b.collection === 'notes')).toMatchObject({ id: note, entry: { title: 'public-title' } });
		for (const body of bodies) {
			expect(body).not.toContain(SECRET);
			expect(body).not.toContain(String(BUDGET));
		}
		await vi.waitFor(() => expect(mails).toEqual(['title=']));
	});
});

describe('a cache tag', () => {
	// the Cache-Tag header of a public cached read names the entries in its body, so it must not name a hidden one
	it('is left out for a relation behind a field rule, and for a collection the reader may not read', async () => {
		const cached = await createApp({
			config: defineConfig({
				collections: [
					{ slug: 'vault', access: { read: 'public' }, fields: [{ name: 'name', type: 'text', required: true }] },
					{
						slug: 'diary',
						access: { read: ({ user }) => user !== null },
						fields: [{ name: 'title', type: 'text', required: true }],
					},
					{
						slug: 'letters',
						access: { read: 'public' },
						cache: { maxAge: 60 },
						fields: [
							{ name: 'title', type: 'text', required: true },
							{ name: 'box', type: 'relation', to: 'vault', access: { read: () => false } },
							{ name: 'open', type: 'relation', to: 'vault' },
							{ name: 'private', type: 'relation', to: 'diary' },
						],
					},
				],
			}),
			db: openDb(':memory:'),
		});
		const call = (method: string, path: string, body?: unknown, bearer?: string) =>
			cached.request(path, {
				method,
				headers: {
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const admin = (
			(await (
				await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })
			).json()) as { token: string }
		).token;
		const made = async (slug: string, body: unknown) =>
			((await (await call('POST', `/api/${slug}?publish=1`, body, admin)).json()) as { id: string }).id;
		const hidden = await made('vault', { name: 'behind a field rule' });
		const shown = await made('vault', { name: 'shown' });
		const diary = await made('diary', { title: 'diary' });
		const letter = await made('letters', { title: 'l', box: hidden, open: shown, private: diary });

		for (const path of [`/api/letters/${letter}?depth=2`, '/api/letters?depth=2']) {
			const res = await call('GET', path);
			expect(res.status).toBe(200);
			const header = `${res.headers.get('cache-tag')} ${res.headers.get('surrogate-key')}`;
			expect(header, path).toContain(`entry:vault:${shown}`);
			expect(header, path).not.toContain(hidden);
			expect(header, path).not.toContain(diary);
			expect(header, path).not.toContain('diary');
		}
		// a reader who passes the rules gets no tag at all, as it is not a public response
		expect((await call('GET', `/api/letters/${letter}?depth=1`, undefined, admin)).headers.get('cache-tag')).toBeNull();
	});
});

describe('a field with access.read and the AI model', () => {
	// POST /api/:collection[/:id]/ai/seo sends what the editor posted to the provider: never a field they may not read
	it('is not sent to the provider, nor returned, for a caller who fails the rule', async () => {
		const sent: string[] = [];
		const aiApp = await createApp({
			config: defineConfig({
				ai: { provider: 'openai-compatible', model: 'm', apiKeyEnv: 'AI_KEY' },
				collections: [
					{
						slug: 'vault',
						useAsTitle: 'name',
						fields: [
							{ name: 'name', type: 'text', required: true },
							{ name: 'secret', type: 'text', access: { read: ({ user }) => user?.role === 'admin' } },
							{ name: 'deep', type: 'group', fields: [{ name: 'inner', type: 'text', ai: false }] },
							{ name: 'seo', type: 'group', seo: true, fields: [{ name: 'title', type: 'text' }] },
						],
					},
				],
			}),
			db: openDb(':memory:'),
			env: { AI_KEY: 'k' },
			aiFetch: async (_url, init) => {
				sent.push(String(init.body));
				return Response.json({ choices: [{ message: { content: `{"title":"t"}` } }] });
			},
		});
		const call = (path: string, bearer?: string, body?: unknown) =>
			aiApp.request(path, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
				body: JSON.stringify(body),
			});
		const admin = (
			(await (
				await call('/api/auth/setup', undefined, { email: 'admin@example.com', password: 'correct horse' })
			).json()) as {
				token: string;
			}
		).token;
		const invite = (await (
			await call('/api/users/invites', admin, { email: 'e@example.com', role: 'editor' })
		).json()) as {
			token: string;
		};
		const editor = (
			(await (await call(`/api/auth/invite/${invite.token}`, undefined, { password: 'long enough' })).json()) as {
				token: string;
			}
		).token;
		const id = ((await (await call('/api/vault', admin, { name: 'v', secret: SECRET })).json()) as { id: string }).id;
		const posted = { name: 'v', secret: SECRET, deep: { inner: SECRET } };
		for (const path of ['/api/vault/ai/seo', `/api/vault/${id}/ai/seo`]) {
			const res = await call(path, editor, posted);
			expect(res.status, path).toBe(200);
			expect(await res.text(), path).not.toContain(SECRET);
		}
		expect(sent).toHaveLength(2);
		// POST /api/:collection/ai/draft sends the posted values as context, and asks only for fields the caller may read
		const draft = await call('/api/vault/ai/draft', editor, { prompt: 'A vault', values: { ...posted, name: '' } });
		expect(draft.status).toBe(200);
		expect(await draft.text()).not.toContain(SECRET);
		expect(sent).toHaveLength(3);
		expect(Object.keys(JSON.parse(sent[2]).response_format.json_schema.schema.properties)).toEqual(['name']);
		for (const body of sent) expect(body).not.toContain(SECRET);
		// POST /api/media/:id/ai/alt sends an image only, never entry data; its site scoping is in ai-alt.test.ts
		aiApp.close();
	});
});

describe('a field with access.read in a checkout', () => {
	// POST /api/shop/checkout reads a product's title and price and sends them to Stripe: a caller who may not read
	// them can't buy the product, nor learn them from the answer or the Stripe page
	it.each(['title', 'price'])('keeps the %s from a caller who fails the rule', async (ruled) => {
		const bodies: string[] = [];
		const stripeFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
			bodies.push(decodeURIComponent(String(init?.body)));
			return Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
		}) as typeof fetch;
		const rule = { read: ({ user }: { user: unknown }) => user !== null };
		const fields = [
			{ name: 'title', type: 'text', required: true } as const,
			...productFields({ currency: 'EUR' }),
		].map((f) => (f.name === ruled ? { ...f, access: rule } : f));
		const shopApp = await createApp({
			config: defineConfig({
				collections: [
					{ slug: 'products', useAsTitle: 'title', access: { read: 'public' }, fields },
					ordersCollection({ currency: 'EUR' }),
				],
				shop: {
					products: 'products',
					orders: 'orders',
					currency: 'EUR',
					successUrl: 'https://example.com/thanks',
					cancelUrl: 'https://example.com/cart',
				},
			}),
			db: openDb(':memory:'),
			env: { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' },
			stripeFetch,
		});
		const call = (path: string, body: unknown, as?: string) =>
			shopApp.request(path, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
				body: JSON.stringify(body),
			});
		const admin = (
			(await (await call('/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).json()) as {
				token: string;
			}
		).token;
		const made = await call(
			'/api/products?publish=1',
			{ title: SECRET, price: { amount: BUDGET, currency: 'EUR' } },
			admin,
		);
		const { id } = (await made.json()) as { id: string };
		const items = [{ product: id, quantity: 1 }];

		const res = await call('/api/shop/checkout', { items });
		const body = await res.text();
		expect(res.status, body).toBe(404);
		expect(body).not.toContain(SECRET);
		expect(body).not.toContain(String(BUDGET));
		expect(bodies).toEqual([]);
		// a reader who passes the rule buys it, with the title and the price sent
		expect((await call('/api/shop/checkout', { items }, admin)).status).toBe(201);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain(SECRET);
		expect(bodies[0]).toContain(String(BUDGET));
		shopApp.close();
	});
});

describe("a field with access.read in a visitor's orders", () => {
	// GET /api/shop/orders gives a visitor their own orders, past the orders collection's read rule (for admins): a
	// field rule the owner put on a field it shows still keeps that field from a visitor who fails it. So does their
	// data export (GET /api/visitors/me/export), which also holds their email, name and address
	const hidden = { lines: SECRET, total: String(BUDGET), email: 'buyer@example.test', shippingAddress: 'Secret Lane' };
	it.each(['lines', 'total', 'email', 'shippingAddress'] as const)(
		'keeps the %s from a visitor who fails the rule',
		async (ruled) => {
			const rule = { read: ({ user }: { user: unknown }) => user !== null };
			const orders = ordersCollection({ currency: 'EUR' });
			const sent: string[] = [];
			const shopApp = await createApp({
				config: defineConfig({
					email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
					visitors: { links: { verify: 'https://e.test/v?t={token}', reset: 'https://e.test/r?t={token}' } },
					collections: [
						{
							slug: 'products',
							useAsTitle: 'title',
							access: { read: 'public' },
							fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR' })],
						},
						{ ...orders, fields: orders.fields.map((f) => (f.name === ruled ? { ...f, access: rule } : f)) },
					],
					shop: {
						products: 'products',
						orders: 'orders',
						currency: 'EUR',
						successUrl: 'https://example.com/thanks',
						cancelUrl: 'https://example.com/cart',
					},
				}),
				db: openDb(':memory:'),
				env: { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' },
				sendEmail: async (_smtp, message) => void sent.push(message.text),
			});
			const call = async (method: string, path: string, body?: unknown, as?: string) =>
				shopApp.request(path, {
					method,
					headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
					body: body === undefined ? undefined : JSON.stringify(body),
				});
			const json = async (res: Response) => (await res.json()) as Record<string, any>;
			const admin = (
				await json(await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
			).token as string;
			await call('POST', '/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1', profile: {} });
			await new Promise((resolve) => setImmediate(resolve));
			await call('POST', '/api/visitors/verify/confirm', {
				token: decodeURIComponent(sent.at(-1)?.match(/t=([\w%-]+)/)?.[1] ?? ''),
				password: 'visitor-pass-1',
			});
			const visitor = (
				await json(await call('POST', '/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' }))
			).token as string;
			const { id: visitorId } = await json(await call('GET', '/api/visitors/me', undefined, visitor));
			const money = { amount: BUDGET, currency: 'EUR' };
			const eur100 = { amount: 100, currency: 'EUR' };
			const made = await call(
				'POST',
				'/api/orders?publish=1',
				{
					state: 'paid',
					checkout: 'cs_test_1',
					email: 'v@example.test',
					visitor: visitorId,
					lines: [{ product: 'p1', title: SECRET, quantity: 1, unit: eur100, total: eur100 }],
					total: money,
					refunded: { amount: 0, currency: 'EUR' },
				},
				admin,
			);
			expect(made.status).toBe(201);

			const res = await call('GET', '/api/shop/orders', undefined, visitor);
			const text = await res.text();
			expect(res.status, text).toBe(200);
			expect(text).not.toContain(hidden[ruled]);
			const [doc] = JSON.parse(text).docs;
			expect(doc).not.toHaveProperty(ruled);
			expect(doc).toHaveProperty('state', 'paid');

			// the export too, and a checkout of theirs (which holds the same email, lines and total) is held to the same rule
			const download = await call('GET', '/api/visitors/me/export', undefined, visitor);
			const exported = await download.text();
			expect(download.status, exported).toBe(200);
			expect(exported).not.toContain(hidden[ruled]);
			const [one] = JSON.parse(exported).orders;
			expect(one).not.toHaveProperty(ruled);
			expect(one).toHaveProperty('state', 'paid');
			shopApp.close();
		},
	);
});

describe('a flag that is not public', () => {
	// GET /api/flags reads the feature-flags collection: a flag that isn't public needs the right to read that
	// collection, from a role or an API key whose collections include it
	it('reaches nobody who may not read the flags collection', async () => {
		const flagged = await createApp({
			config: defineConfig({
				localization: { locales: ['en', 'bg'] },
				collections: config.collections,
				flags: [
					{ key: 'launch', type: 'string', value: SECRET },
					{ key: 'open', type: 'boolean', value: true, public: true },
				],
			}),
			db: openDb(':memory:'),
		});
		const call = (path: string, bearer?: string, method = 'GET', body?: unknown) =>
			flagged.request(path, {
				method,
				headers: {
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const admin = (
			(await (
				await call('/api/auth/setup', undefined, 'POST', { email: 'admin@example.com', password: 'correct horse' })
			).json()) as { token: string }
		).token;
		// a published entry with an override, so the stored value is in play too
		await call('/api/feature-flags?publish=1', admin, 'POST', {
			key: 'launch',
			type: 'string',
			value: `${SECRET}-stored`,
			enabled: true,
			overrides: [{ locale: 'bg', enabled: true, value: `${SECRET}-bg` }],
		});
		const key = async (collections?: string[]) =>
			(
				(await (
					await call('/api/keys', admin, 'POST', {
						name: `k${collections?.join() ?? ''}`,
						access: 'write',
						collections,
					})
				).json()) as { key: string }
			).key;
		const scoped = await key(['vault']);
		const invite = (await (
			await call('/api/users/invites', admin, 'POST', { email: 'v@example.com', role: 'vaulter' })
		).json()) as {
			token: string;
		};
		const vaulter = (
			(await (
				await call(`/api/auth/invite/${invite.token}`, undefined, 'POST', { password: 'long enough' })
			).json()) as {
				token: string;
			}
		).token;
		for (const path of [
			'/api/flags',
			'/api/flags?locale=bg',
			'/api/feature-flags',
			'/api/feature-flags?draft=1',
			// the admin's view and the export are for users who may read the flags collection
			'/api/configuration/flags',
			'/api/configuration/flags?site=main',
			'/api/configuration/flags/export',
			// the environment page carries the flags as GET /api/flags gives them to the caller
			'/api/configuration/environment',
		]) {
			// a key for every collection reads the flags, but is no user, so the admin's view is closed to it
			for (const bearer of [undefined, scoped, vaulter, ...(path.includes('configuration') ? [await key()] : [])]) {
				const res = await call(path, bearer);
				expect(await res.text(), `${path} (${res.status})`).not.toContain(SECRET);
			}
		}
		expect(await (await call('/api/flags')).json()).toEqual({ flags: { open: true } });
		expect(JSON.stringify(await (await call('/api/flags', admin)).json())).toContain(`${SECRET}-stored`);
		expect(JSON.stringify(await (await call('/api/flags?locale=bg', await key())).json())).toContain(`${SECRET}-bg`);
		// a key made for the environment, and scoped away from the flags, sees the public flags only
		const envKey = (
			(await (
				await call('/api/keys', admin, 'POST', {
					name: 'env',
					access: 'read',
					collections: ['vault'],
					environment: true,
				})
			).json()) as { key: string }
		).key;
		const seen = await (await call('/api/configuration/environment', envKey)).text();
		expect(seen).not.toContain(SECRET);
		expect(JSON.parse(seen).settings).toEqual({ flags: { open: true } });
		// an admin does get the value, in the view, in the export and on the environment page
		for (const path of [
			'/api/configuration/flags',
			'/api/configuration/flags/export',
			'/api/configuration/environment',
		])
			expect(await (await call(path, admin)).text(), path).toContain(`${SECRET}-stored`);
		flagged.close();
	});
});

describe('a private file in an entry', () => {
	// A private file opens only through a signed link, and `depth` is how a reader gets one: only a signed-in caller
	// who may read the entry and the field. To anyone else the file is not there, and no response holds a link.
	it('gives a link to signed-in readers only, and never past a field rule', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const sent: string[] = [];
		const filesApp = await createApp({
			config: defineConfig({
				email: { from: 'site@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
				visitors: { links: { verify: 'https://e.test/v?t={token}', reset: 'https://e.test/r?t={token}' } },
				collections: [
					{
						slug: 'files',
						useAsTitle: 'title',
						access: { read: 'public' },
						fields: [
							{ name: 'title', type: 'text', required: true },
							{ name: 'doc', type: 'upload' },
							{ name: 'more', type: 'upload', many: true },
							{ name: 'locked', type: 'upload', access: { read: ({ user }) => user !== null } },
							{ name: 'paid', type: 'upload', private: true },
						],
					},
				],
			}),
			db: openDb(':memory:'),
			uploadsDir: dir,
			sendEmail: async (_smtp, message) => void sent.push(message.text),
		});
		const call = async (method: string, path: string, body?: unknown, as?: string) =>
			filesApp.request(path, {
				method,
				headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const json = async (res: Response) => (await res.json()) as Record<string, any>;
		const admin = (
			await json(await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
		).token as string;
		await call('POST', '/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1', profile: {} });
		await new Promise((resolve) => setImmediate(resolve));
		await call('POST', '/api/visitors/verify/confirm', {
			token: decodeURIComponent(sent.at(-1)?.match(/t=([\w%-]+)/)?.[1] ?? ''),
			password: 'visitor-pass-1',
		});
		const visitor = (
			await json(await call('POST', '/api/visitors/login', { email: 'v@example.test', password: 'visitor-pass-1' }))
		).token as string;
		const key = (await json(await call('POST', '/api/keys', { name: 'site', access: 'read' }, admin))).key as string;
		const upload = async (name: string, isPrivate: boolean) => {
			const form = new FormData();
			form.set('file', new File([`the text of ${name}`], name, { type: 'text/plain' }));
			if (isPrivate) form.set('private', '1');
			const res = await filesApp.request('/api/media', {
				method: 'POST',
				body: form,
				headers: { authorization: `Bearer ${admin}` },
			});
			return (await res.json()) as { id: string; url: string };
		};
		const secret = await upload('secret.txt', true);
		const open = await upload('open.txt', false);

		// a field for private files takes no public one
		const refused = await call('POST', '/api/files', { title: 'x', paid: open.id }, admin);
		expect(refused.status).toBe(400);
		expect((await json(refused)).details.paid[0]).toMatchObject({ code: 'not_private' });

		const made = await json(
			await call(
				'POST',
				'/api/files?publish=1',
				{ title: 'f', doc: secret.id, more: [open.id, secret.id], locked: secret.id, paid: secret.id },
				admin,
			),
		);
		const { token: preview } = await json(await call('POST', `/api/files/${made.id}/preview`, undefined, admin));
		const paths = [
			`/api/files/${made.id}?depth=1`,
			`/api/files/${made.id}?depth=3&draft=1`,
			'/api/files?depth=1',
			'/api/files?depth=2&select=title,doc,more,locked,paid',
		];
		const signed = /\/uploads\/[\w-]+\/secret\.txt\?expires=\d+&sig=[\w-]+/;
		for (const path of paths) {
			for (const as of [undefined, preview]) {
				const res = await call('GET', path, undefined, as);
				const body = await res.text();
				expect(body, `${path} (${res.status})`).not.toContain('sig=');
				if (res.status !== 200) continue;
				const doc = JSON.parse(body).docs?.[0] ?? JSON.parse(body);
				// not there, like a file that was deleted; the public file next to it is
				expect(doc.doc, path).toBeNull();
				expect(doc.paid, path).toBeNull();
				expect(doc.more, path).toEqual([expect.objectContaining({ id: open.id, url: open.url }), null]);
				expect(doc, path).not.toHaveProperty('locked');
			}
			for (const as of [visitor, key]) {
				const res = await call('GET', path, undefined, as);
				if (path.includes('draft=1') && res.status !== 200) continue;
				const body = await json(res);
				const doc = body.docs?.[0] ?? body;
				expect(doc.doc.url, path).toMatch(signed);
				expect(doc.paid.url, path).toMatch(signed);
				expect(doc.more[1].url, path).toMatch(signed);
				// the link works, and the field's own rule still hides the field it is on
				expect((await filesApp.request(doc.doc.url)).status).toBe(200);
				expect(doc, path).not.toHaveProperty('locked');
			}
		}
		// an assistant with a key is signed in
		const tool = await call(
			'POST',
			'/api/mcp',
			{
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'get_entry', arguments: { collection: 'files', id: made.id, depth: 1 } },
			},
			key,
		);
		expect(await tool.text()).toMatch(/expires=\d+&sig=/);
		// without depth nobody is given a link
		expect(await (await call('GET', `/api/files/${made.id}`, undefined, visitor)).text()).not.toContain('sig=');
		filesApp.close();
		rmSync(dir, { recursive: true, force: true });
	});
});

describe("a product's files to download", () => {
	// The shop gives the files in a product's `downloads` to the orders that bought it, through GET /api/shop/orders.
	// The field is read by staff alone, so no reader of the products is given a link, and an order gives links only to
	// the visitor it belongs to.
	it('reach the buyer through their order, and nobody through the products or an order of someone else', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
		const sent: string[] = [];
		const shopApp = await createApp({
			config: defineConfig({
				email: { from: 'shop@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
				visitors: { links: { verify: 'https://e.test/v?t={token}', reset: 'https://e.test/r?t={token}' } },
				collections: [
					{
						slug: 'products',
						useAsTitle: 'title',
						access: { read: 'public' },
						fields: [
							{ name: 'title', type: 'text', required: true },
							...productFields({ currency: 'EUR', downloads: true }),
						],
					},
					ordersCollection({ currency: 'EUR' }),
				],
				shop: {
					products: 'products',
					orders: 'orders',
					currency: 'EUR',
					successUrl: 'https://example.com/thanks',
					cancelUrl: 'https://example.com/cart',
				},
			}),
			db: openDb(':memory:'),
			uploadsDir: dir,
			env: { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' },
			sendEmail: async (_smtp, message) => void sent.push(message.text),
		});
		const call = async (method: string, path: string, body?: unknown, as?: string) =>
			shopApp.request(path, {
				method,
				headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const json = async (res: Response) => (await res.json()) as Record<string, any>;
		const admin = (
			await json(await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
		).token as string;
		const visitor = async (email: string) => {
			await call('POST', '/api/visitors/signup', { email, password: 'visitor-pass-1', profile: {} });
			await new Promise((resolve) => setImmediate(resolve));
			await call('POST', '/api/visitors/verify/confirm', {
				token: decodeURIComponent(sent.at(-1)?.match(/t=([\w%-]+)/)?.[1] ?? ''),
				password: 'visitor-pass-1',
			});
			const { token } = await json(await call('POST', '/api/visitors/login', { email, password: 'visitor-pass-1' }));
			return { token: token as string, id: (await json(await call('GET', '/api/visitors/me', undefined, token))).id };
		};
		const buyer = await visitor('buyer@example.test');
		const stranger = await visitor('stranger@example.test');
		const key = (await json(await call('POST', '/api/keys', { name: 'site', access: 'read' }, admin))).key as string;
		const form = new FormData();
		form.set('file', new File([SECRET], 'book.txt', { type: 'text/plain' }));
		form.set('private', '1');
		const file = await json(
			await shopApp.request('/api/media', {
				method: 'POST',
				body: form,
				headers: { authorization: `Bearer ${admin}` },
			}),
		);
		const eur = (amount: number) => ({ amount, currency: 'EUR' });
		const product = await json(
			await call('POST', '/api/products?publish=1', { title: 'E-book', price: eur(900), downloads: [file.id] }, admin),
		);
		const orderOf = async (visitorId: string, checkout: string) => {
			const res = await call(
				'POST',
				'/api/orders?publish=1',
				{
					state: 'paid',
					checkout,
					email: 'someone@example.test',
					visitor: visitorId,
					lines: [{ product: product.id, title: 'E-book', quantity: 1, unit: eur(900), total: eur(900) }],
					total: eur(900),
					refunded: eur(0),
				},
				admin,
			);
			expect(res.status).toBe(201);
			return (await json(res)).id as string;
		};
		const bought = await orderOf(buyer.id, 'cs_test_1');

		// the products: the field is not there for anyone who is not staff, whatever they ask for
		for (const as of [undefined, buyer.token, stranger.token, key]) {
			for (const path of [
				`/api/products/${product.id}`,
				`/api/products/${product.id}?depth=2`,
				'/api/products?depth=1',
				'/api/products?select=downloads&depth=1',
				`/api/products?where[downloads][eq]=${file.id}`,
				'/api/products?sort=downloads',
				`/api/products/${product.id}/versions`,
			]) {
				const body = await (await call('GET', path, undefined, as)).text();
				expect(body, path).not.toContain('sig=');
				expect(body, path).not.toContain(file.id);
			}
		}

		// the orders: the buyer's own holds the link, and it opens the file
		const mine = await json(await call('GET', '/api/shop/orders', undefined, buyer.token));
		expect(mine.docs.map((d: { id: string }) => d.id)).toEqual([bought]);
		const [link] = mine.docs[0].downloads;
		expect(link.url).toContain(`&order=${bought}`);
		const served = await shopApp.request(link.url);
		expect(served.status).toBe(200);
		expect(await served.text()).toBe(SECRET);
		// someone else's list holds no order and no link, and neither does a caller who is not a visitor
		const theirs = await (await call('GET', '/api/shop/orders', undefined, stranger.token)).text();
		expect(JSON.parse(theirs).docs).toEqual([]);
		for (const as of [undefined, key, admin]) {
			const res = await call('GET', '/api/shop/orders', undefined, as);
			expect(res.status).not.toBe(200);
			expect(await res.text()).not.toContain('sig=');
		}
		// the link is of the buyer's order: the same file under the order of another, or under no order, is refused
		const other = await orderOf(stranger.id, 'cs_test_2');
		await call('PATCH', `/api/orders/${other}?publish=1`, { state: 'cancelled' }, admin);
		expect(JSON.stringify(await json(await call('GET', '/api/shop/orders', undefined, stranger.token)))).not.toContain(
			'sig=',
		);
		expect((await shopApp.request(link.url.replace(bought, other))).status).toBe(404);
		expect((await shopApp.request(link.url.replace(/&order=.*$/, ''))).status).toBe(404);
		// the buyer's data export describes the order, and holds no link
		const exported = await (await call('GET', '/api/visitors/me/export', undefined, buyer.token)).text();
		expect(exported).toContain(bought);
		expect(exported).not.toContain('sig=');
		shopApp.close();
		rmSync(dir, { recursive: true, force: true });
	});
});

describe('a draft of a public collection, reached through a relation', async () => {
	// `depth` fills in the entries a relation points to, in the view of the request. A draft is for those who may
	// read the drafts of that collection, so a caller who can't read them there gets the published copy, or nothing.
	const DRAFT = 'zq-draft-only-name';
	const EDIT = 'zq-edited-draft-name';
	const drafts = defineConfig({
		roles: {
			blogger: { collections: { posts: ['read', 'update'] } },
			curator: { collections: { posts: ['read'], authors: ['read'] } },
		},
		collections: [
			{
				slug: 'authors',
				useAsTitle: 'name',
				access: { read: 'public' },
				fields: [{ name: 'name', type: 'text', required: true }],
			},
			{
				slug: 'posts',
				useAsTitle: 'title',
				fields: [
					{ name: 'title', type: 'text', required: true },
					{ name: 'author', type: 'relation', to: 'authors' },
				],
			},
		],
	});
	const draftApp = await createApp({ config: drafts, db: openDb(':memory:') });
	const call = (method: string, path: string, body?: unknown, as?: string) =>
		draftApp.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(as ? { authorization: `Bearer ${as}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const json = async (res: Response) => {
		const text = await res.text();
		expect(res.status, text).toBeLessThan(300);
		return JSON.parse(text);
	};
	const joined = async (admin: string, role: string) => {
		const invite = await json(await call('POST', '/api/users/invites', { email: `${role}@example.com`, role }, admin));
		return (await json(await call('POST', `/api/auth/invite/${invite.token}`, { password: 'long enough' })))
			.token as string;
	};
	const keyFor = async (admin: string, collections: string[]) =>
		(await json(await call('POST', '/api/keys', { name: collections.join('-'), access: 'write', collections }, admin)))
			.key;

	let admin: string;
	let unpublished: string; // an author that was never published
	let edited: string; // an author whose published copy differs from the draft
	let withUnpublished: string; // posts that point to them
	let withEdited: string;
	let callers: Record<string, string>;

	beforeAll(async () => {
		admin = (
			await json(await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
		).token;
		const make = async (slug: string, body: unknown, publish = false) =>
			(await json(await call('POST', `/api/${slug}${publish ? '?publish=1' : ''}`, body, admin))).id as string;
		unpublished = await make('authors', { name: DRAFT });
		edited = await make('authors', { name: 'Published name' }, true);
		await json(await call('PATCH', `/api/authors/${edited}`, { name: EDIT }, admin));
		withUnpublished = await make('posts', { title: 'one', author: unpublished }, true);
		withEdited = await make('posts', { title: 'two', author: edited }, true);
		callers = {
			blogger: await joined(admin, 'blogger'),
			scopedKey: await keyFor(admin, ['posts']),
		};
	});

	// the one thing that must not reach a caller without draft rights on the authors
	const paths = [
		(id: string) => `/api/posts/${id}?draft=1&depth=1`,
		(id: string) => `/api/posts/${id}?draft=1&depth=3`,
		() => '/api/posts?draft=1&depth=1',
		() => '/api/posts?draft=1&depth=2&limit=1',
	];

	it.each(['blogger', 'scopedKey'])(
		'is not returned to %s, who may read the posts but not the drafts of the authors',
		async (who) => {
			// the draft itself is refused to them
			expect((await call('GET', `/api/authors/${unpublished}?draft=1`, undefined, callers[who])).status).toBe(403);
			for (const path of paths) {
				for (const id of [withUnpublished, withEdited]) {
					const res = await call('GET', path(id), undefined, callers[who]);
					const body = await res.text();
					expect(res.status, body).toBe(200);
					expect(body, path(id)).not.toContain(DRAFT);
					expect(body, path(id)).not.toContain(EDIT);
				}
			}
			// what is live of an author is still filled in, and an author never published is not there
			const one = await json(await call('GET', `/api/posts/${withEdited}?draft=1&depth=1`, undefined, callers[who]));
			expect(one.author).toMatchObject({ id: edited, name: 'Published name' });
			const none = await json(
				await call('GET', `/api/posts/${withUnpublished}?draft=1&depth=1`, undefined, callers[who]),
			);
			expect(none.author).toBeNull();
		},
	);

	it('is still returned to a caller who may read the drafts of the authors', async () => {
		const curator = await joined(admin, 'curator');
		const both = await keyFor(admin, ['posts', 'authors']);
		for (const as of [admin, curator, both]) {
			const res = await json(await call('GET', `/api/posts/${withUnpublished}?draft=1&depth=1`, undefined, as));
			expect(res.author).toMatchObject({ id: unpublished, name: DRAFT });
			const list = await json(await call('GET', '/api/posts?draft=1&depth=1', undefined, as));
			expect(JSON.stringify(list)).toContain(EDIT);
		}
	});

	it('is not part of what anyone gets without ?draft=1', async () => {
		// the posts are not public: no token gets a refusal, the others the entry
		const expected: [string | undefined, number][] = [
			[undefined, 401],
			[callers.blogger, 200],
			[callers.scopedKey, 200],
			[admin, 200],
		];
		for (const [as, status] of expected) {
			const res = await call('GET', `/api/posts/${withEdited}?depth=1`, undefined, as);
			const body = await res.text();
			expect(res.status, body).toBe(status);
			expect(body).not.toContain(DRAFT);
			expect(body).not.toContain(EDIT);
		}
	});
});

describe('the entries that point to a shared entry, for a role limited to a site', async () => {
	const TITLE = 'zq-site-b-title';
	const sited = defineConfig({
		sites: [{ name: 'a' }, { name: 'b' }],
		roles: { 'only-a': { collections: { pages: ['read'], authors: ['read'] }, sites: ['a'] } },
		collections: [
			{ slug: 'authors', shared: true, useAsTitle: 'name', fields: [{ name: 'name', type: 'text' }] },
			{
				slug: 'pages',
				useAsTitle: 'title',
				fields: [
					{ name: 'title', type: 'text' },
					{ name: 'author', type: 'relation', to: 'authors' },
				],
			},
		],
	});
	const siteApp = await createApp({ config: sited, db: openDb(':memory:') });
	const call = (method: string, path: string, body?: unknown, as?: string) =>
		siteApp.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(as ? { authorization: `Bearer ${as}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});

	it('lists nothing of a site the role may not use, and the entries of one it may', async () => {
		const admin = (
			(await (
				await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })
			).json()) as {
				token: string;
			}
		).token;
		const made = async (path: string, body: unknown) =>
			((await (await call('POST', path, body, admin)).json()) as { id: string }).id;
		const author = await made('/api/authors', { name: 'Ana' });
		const onA = await made('/api/pages?site=a', { title: 'on a', author });
		const onB = await made('/api/pages?site=b', { title: TITLE, author });
		const invite = (await (
			await call('POST', '/api/users/invites', { email: 'a@example.com', role: 'only-a' }, admin)
		).json()) as {
			token: string;
		};
		const joined = await call('POST', `/api/auth/invite/${invite.token}`, { password: 'long enough' });
		const sam = ((await joined.json()) as { token: string }).token;

		// the page of site b is refused to this role, and so are the titles of the pages that point to the author
		expect((await call('GET', `/api/pages/${onB}?site=b`, undefined, sam)).status).toBe(403);
		const res = await call('GET', `/api/authors/${author}/references?site=b`, undefined, sam);
		const body = await res.text();
		expect(body).not.toContain(TITLE);
		expect(body).not.toContain(onB);
		expect(res.status === 403 || JSON.parse(body).docs.length === 0).toBe(true);

		// its own site is listed, and an admin, who may use every site, sees site b
		const own = await (await call('GET', `/api/authors/${author}/references?site=a`, undefined, sam)).json();
		expect(own.docs.map((d: { id: string }) => d.id)).toEqual([onA]);
		const all = await (await call('GET', `/api/authors/${author}/references?site=b`, undefined, admin)).json();
		expect(all.docs.map((d: { id: string }) => d.id)).toEqual([onB]);
	});
});

describe('the title of an entry in the trash and in a release', async () => {
	// A title is read from the entry, so it follows the rules of reading it: the read rule of the collection, and the
	// one of the title field. An editor may delete and publish entries it can't read, and sees them listed by id.
	const HR = 'zq-hr-secret-name';
	const STAFF = 'zq-staff-secret-name';
	const OPEN = 'zq-open-title';
	const isAdmin = ({ user }: { user: { role: string } | null }) => user?.role === 'admin';
	const titles = defineConfig({
		collections: [
			{
				slug: 'hr',
				useAsTitle: 'name',
				access: { read: isAdmin },
				fields: [{ name: 'name', type: 'text', required: true }],
			},
			{
				slug: 'staff',
				useAsTitle: 'name',
				fields: [{ name: 'name', type: 'text', required: true, access: { read: isAdmin } }],
			},
			{
				slug: 'pages',
				useAsTitle: 'title',
				fields: [{ name: 'title', type: 'text', required: true }],
			},
		],
	});
	const titleApp = await createApp({ config: titles, db: openDb(':memory:') });
	const call = (method: string, path: string, body?: unknown, as?: string) =>
		titleApp.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(as ? { authorization: `Bearer ${as}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const json = async (res: Response) => {
		const text = await res.text();
		expect(res.status, text).toBeLessThan(300);
		return JSON.parse(text);
	};

	let admin: string;
	let editor: string;
	let ids: Record<string, string>; // in the release
	let trashed: Record<string, string>;
	let releaseId: string;

	beforeAll(async () => {
		admin = (
			await json(await call('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
		).token;
		const invite = await json(
			await call('POST', '/api/users/invites', { email: 'editor@example.com', role: 'editor' }, admin),
		);
		editor = (await json(await call('POST', `/api/auth/invite/${invite.token}`, { password: 'long enough' }))).token;
		const make = async (slug: string, body: unknown) =>
			(await json(await call('POST', `/api/${slug}`, body, admin))).id as string;
		// one set of entries in a release, another in the trash
		const slugs = ['hr', 'staff', 'pages'];
		const body = (slug: string) => ({
			[slug === 'pages' ? 'title' : 'name']: { hr: HR, staff: STAFF, pages: OPEN }[slug],
		});
		ids = {};
		trashed = {};
		for (const slug of slugs) {
			ids[slug] = await make(slug, body(slug));
			trashed[slug] = await make(slug, body(slug));
		}
		releaseId = (await json(await call('POST', '/api/releases', { name: 'Autumn' }, admin))).id;
		for (const slug of slugs) {
			const item = { collection: slug, id: ids[slug], action: 'publish' };
			await json(await call('POST', `/api/releases/${releaseId}/items`, item, admin));
			expect((await call('DELETE', `/api/${slug}/${trashed[slug]}`, undefined, admin)).status).toBe(204);
		}
		// the editor can't read what these rules close, but may delete and publish it
		expect((await call('GET', `/api/hr/${ids.hr}?draft=1`, undefined, editor)).status).toBe(403);
		const own = await call('GET', `/api/staff/${ids.staff}?draft=1`, undefined, editor);
		expect(own.status).toBe(200);
		expect(await own.text()).not.toContain(STAFF);
	});

	const trashOf = async (as: string) => {
		const list = (await json(await call('GET', '/api/trash', undefined, as))) as {
			collection: string;
			id: string;
			title: string;
		}[];
		return new Map(list.map((entry) => [entry.collection, entry]));
	};
	const itemsOf = async (as: string) => {
		const release = await json(await call('GET', `/api/releases/${releaseId}`, undefined, as));
		return new Map(
			(release.items as { collection: string; entryId: string; entry: { title: string; status: string | null } }[]).map(
				(item) => [item.collection, item],
			),
		);
	};

	it('is not in the trash for an editor who may not read the entry or its title, and still is for an admin', async () => {
		const theirs = await trashOf(editor);
		const all = JSON.stringify([...theirs.values()]);
		expect(all).not.toContain(HR);
		expect(all).not.toContain(STAFF);
		// the entries stay listed, by their id, so that they can still be restored
		expect(theirs.get('hr')).toMatchObject({ id: trashed.hr, title: trashed.hr });
		expect(theirs.get('staff')).toMatchObject({ id: trashed.staff, title: trashed.staff });
		const mine = await trashOf(admin);
		expect(mine.get('hr')?.title).toBe(HR);
		expect(mine.get('staff')?.title).toBe(STAFF);
	});

	it('is shown in the trash for an editor who may read it', async () => {
		expect((await trashOf(editor)).get('pages')?.title).toBe(OPEN);
	});

	it('can still be restored by an editor who may delete the entry', async () => {
		// its own entry, so that the other tests don't depend on when this one runs
		const own = (await json(await call('POST', '/api/hr', { name: HR }, admin))).id as string;
		expect((await call('DELETE', `/api/hr/${own}`, undefined, admin)).status).toBe(204);
		expect((await call('POST', `/api/trash/hr/${own}/restore`, undefined, editor)).status).toBe(200);
		expect((await call('GET', `/api/hr/${own}?draft=1`, undefined, admin)).status).toBe(200);
	});

	it('is not in a release for an editor who may not read the entry or its title, and still is for an admin', async () => {
		const theirs = await itemsOf(editor);
		const all = JSON.stringify([...theirs.values()]);
		expect(all).not.toContain(HR);
		expect(all).not.toContain(STAFF);
		// listed, by id, and without the status of what they may not read
		expect(theirs.get('hr')?.entry).toMatchObject({ title: ids.hr, status: null });
		// the entry itself is readable, so its status is not hidden, only the title that its field would give
		expect(theirs.get('staff')?.entry).toMatchObject({ title: ids.staff, status: 'draft' });
		const mine = await itemsOf(admin);
		expect(mine.get('hr')?.entry).toMatchObject({ title: HR, status: 'draft' });
		expect(mine.get('staff')?.entry.title).toBe(STAFF);
	});

	it('is shown in a release for an editor who may read it', async () => {
		expect((await itemsOf(editor)).get('pages')?.entry).toMatchObject({ title: OPEN, status: 'draft' });
	});
});

describe('a localized field with access.read and its translations', () => {
	// the statuses, their counts, the list's filter, approving and translating again
	it('is not told of, counted, approved or sent to the provider for a caller who fails the rule', async () => {
		const sent: string[] = [];
		const config = defineConfig({
			localization: { locales: ['en', 'bg'] },
			translation: {
				translate: ({ texts }) => {
					sent.push(...texts);
					return texts;
				},
			},
			collections: [
				{
					slug: 'pages',
					fields: [
						{ name: 'title', type: 'text', localized: true },
						{ name: 'secret', type: 'text', localized: true, access: { read: ({ user }) => user !== null } },
					],
				},
			],
		});
		const app = await createApp({ config, db: openDb(':memory:') });
		const call = async (token: string, method: string, path: string, body?: unknown) => {
			const res = await app.request(path, {
				method,
				headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			return { status: res.status, body: (await res.json()) as any };
		};
		const account = { email: 'admin@example.com', password: 'password123' };
		const admin = (await call('', 'POST', '/api/auth/setup', account)).body.token as string;
		const made = (await call(admin, 'POST', '/api/keys', { name: 'w', access: 'write' })).body;
		const key = (made.token ?? made.key) as string;
		const page = { title: { en: 'Hi', bg: 'Здрасти' }, secret: { en: SECRET } };
		const { id } = (await call(admin, 'POST', '/api/pages?locale=all', page)).body;

		// the secret is missing in Bulgarian, which only a reader who passes the rule is told
		expect((await call(admin, 'GET', `/api/pages/${id}/translations`)).body.bg.status).toBe('missing');
		expect((await call(key, 'GET', `/api/pages/${id}/translations`)).body.bg).toEqual({
			status: 'ok',
			fields: { title: 'ok' },
		});
		const none = { missing: 0, outdated: 0, review: 0, ok: 1 };
		expect((await call(key, 'GET', '/api/pages/translations')).body).toEqual({ bg: none });
		expect((await call(key, 'GET', '/api/pages?draft=1&translation=bg:missing')).body.docs).toEqual([]);

		await call(key, 'POST', `/api/pages/${id}/translate`, { from: 'en', to: 'bg' });
		await call(key, 'POST', `/api/pages/${id}/translate`, { from: 'en', to: 'bg', fields: ['secret'] });
		expect(sent).toEqual([]);

		await call(admin, 'POST', `/api/pages/${id}/translate`, { from: 'en', to: 'bg' });
		expect(sent).toEqual([SECRET]);
		const tried = await call(key, 'POST', `/api/pages/${id}/translations`, { locale: 'bg' });
		expect(tried.body).toEqual({ approved: [] });
		expect((await call(admin, 'GET', `/api/pages/${id}/translations`)).body.bg.fields.secret).toBe('review');
	});
});
