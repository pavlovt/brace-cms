import { beforeAll, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

// A guard for the rule in AGENTS.md: a field with `access.read` reaches nobody who fails the rule, through
// any way of reading. Add every new read path (query parameter, endpoint, export) to `paths`.

const SECRET = 'zq-secret-value';

const config = defineConfig({
	collections: [
		{
			slug: 'vault',
			useAsTitle: 'name',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'secret', type: 'text', access: { read: ({ user }) => user !== null } },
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
const app = createApp({ config, db });
const send = (method: string, path: string, body?: unknown, token?: string) =>
	app.request(path, {
		method,
		headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});

let token: string;
let vaultId: string;
let letterId: string;

beforeAll(async () => {
	token = ((await (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).json()) as { token: string }).token;
	const made = async (slug: string, body: unknown) => ((await (await send('POST', `/api/${slug}?publish=1`, body, token)).json()) as { id: string }).id;
	vaultId = await made('vault', { name: 'v', secret: SECRET });
	// a second entry, so that `limit=1` has a next page and so a cursor
	await made('vault', { name: 'w', secret: `${SECRET}-2` });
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

describe('a relation field with access.read', () => {
	it.each(['/api/letters?depth=3', '/api/letters/:id?depth=3', '/api/letters?depth=2&sort=title', '/api/letters?select=box&depth=1'])(
		'is not loaded for a reader who fails the rule, through %s',
		async (template) => {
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
		},
	);

	it('is filled in for a reader who passes the rule', async () => {
		const res = await send('GET', `/api/letters/${letterId}?depth=1`, undefined, token);
		expect(await res.json()).toMatchObject({ box: { id: vaultId, name: 'v' } });
	});
});
