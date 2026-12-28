// What the admin does when its API answers with an error, and what it sends to the API. A second copy of the built
// admin (apps/admin/build) runs against an API made here, which answers as each test says.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { request } from '@playwright/test';
import { expect, test } from './fixtures.ts';

type Answer = { status: number; body: unknown };
const me: Answer = {
	status: 200,
	body: {
		user: { id: 'u1', email: 'ann@example.com', role: 'admin' },
		permissions: {},
		twoFactor: { enabled: false, required: false },
	},
};
/** What the API answers by path; a string is sent as the HTML page of a proxy, anything else as JSON. */
let answers = new Map<string, Answer>();
/** The requests the API got that could write something. */
let writes: string[] = [];
/** The path of every request that only reads. */
let reads: string[] = [];
/** An answer that depends on who asks; given a moment later, so that requests of two visitors overlap. */
let perToken: ((path: string, token: string) => Answer | undefined) | undefined;
let api: Server;
let admin: ChildProcess;
let adminURL = '';

const listen = (server: Server) =>
	new Promise<number>((resolve) =>
		server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
	);

test.beforeAll(async () => {
	api = createServer((req, res) => {
		const path = req.url!.split('?')[0];
		if (req.method !== 'GET') writes.push(`${req.method} ${req.url}`);
		else reads.push(path);
		const own = perToken?.(path, req.headers.authorization?.replace('Bearer ', '') ?? '');
		const answer = own ?? answers.get(path) ?? { status: 200, body: [] };
		const html = typeof answer.body === 'string';
		setTimeout(
			() => {
				res.writeHead(answer.status, { 'content-type': html ? 'text/html' : 'application/json' });
				res.end(html ? (answer.body as string) : JSON.stringify(answer.body));
			},
			perToken ? 150 : 0,
		);
	});
	const apiPort = await listen(api);
	const probe = createServer();
	const port = await listen(probe);
	await new Promise((resolve) => probe.close(resolve));
	adminURL = `http://127.0.0.1:${port}`;
	admin = spawn(process.execPath, [fileURLToPath(new URL('../build/index.js', import.meta.url))], {
		stdio: 'ignore',
		env: {
			...process.env,
			CMS_API_URL: `http://127.0.0.1:${apiPort}`,
			HOST: '127.0.0.1',
			PORT: String(port),
			ORIGIN: adminURL,
		},
	});
	await expect
		.poll(() =>
			fetch(`${adminURL}/favicon.ico`).then(
				() => true,
				() => false,
			),
		)
		.toBe(true);
});

test.afterAll(() => {
	admin?.kill();
	api?.close();
});

/** A request of a signed-in browser to that admin, without following redirects. */
const get = async (path: string, token = 'a-token') => {
	const context = await request.newContext({
		baseURL: adminURL,
		extraHTTPHeaders: { cookie: `brace_session=${token}` },
		storageState: { cookies: [], origins: [] },
	});
	const res = await context.get(path, { maxRedirects: 0 });
	const result = { status: res.status(), headers: res.headers(), text: await res.text() };
	await context.dispose();
	return result;
};

test('only a 401 about the session signs the user out', async () => {
	for (const status of [429, 500, 502]) {
		answers = new Map([['/api/auth/me', { status, body: { error: 'failed' } }]]);
		const res = await get('/');
		expect(res.headers['set-cookie'] ?? '', String(status)).not.toContain('brace_session=;');
		expect(res.status, String(status)).toBe(200);
		expect(res.text).toContain(`API error ${status}`);
	}
	answers = new Map([['/api/auth/me', { status: 401, body: { error: 'unauthorized' } }]]);
	const res = await get('/');
	expect(res.headers['set-cookie']).toContain('brace_session=;');
	expect(res.status).toBe(303);
});

test('an error page of a proxy is an error of the API, not a crash', async () => {
	answers = new Map([['/api/auth/me', { status: 502, body: '<h1>Bad gateway</h1>' }]]);
	const page = await get('/');
	expect(page.status).toBe(200);
	expect(page.text).toContain('API error 502');

	answers = new Map([
		['/api/auth/me', me],
		['/api/media', { status: 413, body: '<h1>Request Entity Too Large</h1>' }],
	]);
	expect((await get('/media/items')).status).toBe(413);
	// an answer that says all is well and is not the API's
	answers.set('/api/media', { status: 200, body: '<h1>Sign in to the network</h1>' });
	expect((await get('/media/items')).status).toBe(502);
});

test('a save without the entry sends nothing to the API', async () => {
	// every field optional: the API would take a null for each
	const collections = [{ slug: 'notes', fields: [{ name: 'text', type: 'text' }] }];
	answers = new Map([
		['/api/auth/me', me],
		['/api/collections', { status: 200, body: collections }],
	]);
	const context = await request.newContext({
		baseURL: adminURL,
		extraHTTPHeaders: { cookie: 'brace_session=a-token', origin: adminURL, accept: 'application/json' },
		storageState: { cookies: [], origins: [] },
	});
	writes = [];
	for (const form of [{}, { doc: 'not json' }, { doc: '[]' }] as Record<string, string>[]) {
		const res = await context.post('/notes/n1?/save', { form, headers: { 'x-sveltekit-action': 'true' } });
		expect(await res.json()).toMatchObject({ type: 'failure', status: 400 });
	}
	expect(writes).toEqual([]);
	await context.dispose();
});

/** What a page of a collection asks for, besides who the visitor is. */
const notes = (label: string): [string, Answer][] => [
	['/api/collections', { status: 200, body: [{ slug: 'notes', labels: { plural: label }, fields: [] }] }],
	['/api/notes/access', { status: 200, body: { create: true, fields: {} } }],
	['/api/notes', { status: 200, body: { docs: [], total: 0, page: 1, limit: 20 } }],
];
const admins: Answer = {
	...me,
	body: { ...(me.body as object), permissions: { collections: {}, admin: false, cache: false } },
};

test('what one page asked is not kept for the next', async () => {
	answers = new Map([['/api/auth/me', admins], ...notes('Notes')]);
	reads = [];
	expect((await get('/notes')).status).toBe(200);
	expect((await get('/notes')).status).toBe(200);
	expect(reads.filter((path) => path === '/api/collections')).toHaveLength(2);
});

test('visitors who ask at the same moment are each given their own answer', async () => {
	answers = new Map();
	perToken = (path, token) => (path === '/api/auth/me' ? admins : new Map(notes(`Only-${token}`)).get(path));
	try {
		const tokens = ['ann-1', 'bob-2', 'cyd-3', 'dan-4'];
		const pages = await Promise.all(tokens.map((token) => get('/notes', token)));
		for (const [i, page] of pages.entries()) {
			const seen = new Set(page.text.match(/Only-[a-z]+-\d/g));
			expect([...seen], tokens[i]).toEqual([`Only-${tokens[i]}`]);
		}
	} finally {
		perToken = undefined;
	}
});
