import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, type Form } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';

const fields: Form['fields'] = [
	{ name: 'name', type: 'text', required: true },
	{ name: 'email', type: 'email' },
	{ name: 'message', type: 'textarea' },
	{ name: 'people', type: 'number' },
	{ name: 'news', type: 'boolean' },
];

const config = defineConfig({
	collections: [],
	email: { from: 'site@example.com', smtp: { host: 'mail.example.com' } },
	forms: [
		{
			slug: 'contact',
			label: 'Contact',
			fields,
			notify: { to: ['team@example.com'] },
			autoReply: { field: 'email', subject: 'Thanks', text: 'We got it.' },
			rateLimit: false,
			redirect: 'https://example.com/thanks',
			hooks: {
				beforeSubmit: [
					({ data, cancel }) => {
						if (data.name === 'spam') cancel('no thanks');
						data.name = String(data.name).trim();
					},
				],
				afterSubmit: [
					({ data }) => {
						if (data.name === 'broken') throw new Error('no');
					},
				],
			},
		},
		{ slug: 'quiet', fields, store: false, notify: { to: ['team@example.com'] } },
		{
			slug: 'guarded',
			fields,
			captcha: { provider: 'turnstile', secret: 'shh' },
			rateLimit: { max: 2, minutes: 10 },
			retentionDays: 30,
		},
	],
});

let db: ReturnType<typeof openDb>;
let app: Awaited<ReturnType<typeof createApp>>;
let admin: string;
let mails: Message[];
let captchaCalls: URLSearchParams[];

const send = async (method: string, path: string, body?: unknown, token?: string) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	return {
		status: res.status,
		headers: res.headers,
		body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
	};
};
const submit = (form: string, data: unknown) => send('POST', `/api/forms/${form}`, data);
const list = async (query = '') => (await send('GET', `/api/forms/contact/submissions${query}`, undefined, admin)).body;
const count = (form: string) =>
	(db.prepare('SELECT count(*) AS n FROM submissions WHERE form = ?').get(form) as { n: number }).n;

beforeEach(async () => {
	db = openDb(':memory:');
	mails = [];
	captchaCalls = [];
	app = await createApp({
		config,
		db,
		sendEmail: async (_, message) => void mails.push(message),
		captchaFetch: (async (_url: unknown, init: RequestInit) => {
			const params = init.body as URLSearchParams;
			captchaCalls.push(params);
			return Response.json({ success: params.get('response') === 'good' });
		}) as typeof fetch,
	});
	admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});

describe('forms', () => {
	it('stores a checked submission, emails it and replies with the fixed text', async () => {
		expect((await submit('nope', {})).status).toBe(404);
		expect((await submit('contact', {})).body.issues).toHaveProperty('name');
		expect((await submit('contact', { name: 'a', other: 1 })).status).toBe(400);
		const result = await submit('contact', { name: ' Ann ', email: 'ann@example.com', message: 'Hi' });
		expect(result.status).toBe(201);
		const { docs, total } = await list();
		expect(total).toBe(1);
		expect(docs[0]).toMatchObject({ id: result.body.id, name: 'Ann', email: 'ann@example.com' });
		await vi.waitFor(() => expect(mails).toHaveLength(2));
		expect(mails[0]).toMatchObject({
			to: ['team@example.com'],
			subject: 'New submission: Contact',
			replyTo: 'ann@example.com',
		});
		expect(mails[0].text).toContain('Message: Hi');
		expect(mails[1]).toMatchObject({ to: ['ann@example.com'], subject: 'Thanks', text: 'We got it.' });
		// the sender's address and browser are nowhere, not in the audit log either
		expect(db.prepare(`SELECT count(*) AS n FROM audit_log WHERE action LIKE '%/api/forms%'`).get()).toEqual({ n: 0 });
	});

	it('takes a plain HTML form and sends it on', async () => {
		const res = await app.request('/api/forms/contact', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ name: 'Bo', email: '', people: '3', news: 'on', _next: 'x' }),
		});
		expect(res.status).toBe(303);
		expect(res.headers.get('location')).toBe('https://example.com/thanks');
		expect((await list()).docs[0]).toMatchObject({ name: 'Bo', people: 3, news: true });
		expect((await list()).docs[0]).not.toHaveProperty('email');
	});

	it('quietly drops what fills in the hidden field', async () => {
		expect((await submit('contact', { name: 'bot', _honeypot: 'x' })).status).toBe(201);
		expect(count('contact')).toBe(0);
		expect(mails).toEqual([]);
	});

	it('asks the captcha provider, and limits one address', async () => {
		expect((await submit('guarded', { name: 'a' })).body.error).toBe('captcha');
		expect((await submit('guarded', { name: 'a', captcha: 'good' })).status).toBe(201);
		expect(Object.fromEntries(captchaCalls[0])).toMatchObject({ secret: 'shh', response: 'good' });
		const third = await submit('guarded', { name: 'a', captcha: 'good' });
		expect(third.status).toBe(429);
		expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(count('guarded')).toBe(1);
	});

	it('limits forms by client address according to trustProxy', async () => {
		const postAs = (target: Awaited<ReturnType<typeof createApp>>, xff: string, remote = '127.0.0.1') =>
			target.request(
				'/api/forms/guarded',
				{
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-forwarded-for': xff },
					body: JSON.stringify({ name: 'a', captcha: 'good' }),
				},
				{ incoming: { socket: { remoteAddress: remote, remotePort: 1, remoteFamily: 'IPv4' } } },
			);
		// trustProxy off: spoofed X-Forwarded-For from 127.0.0.1 still shares the 127.0.0.1 bucket
		expect((await postAs(app, '203.0.113.1')).status).toBe(201);
		expect((await postAs(app, '203.0.113.2')).status).toBe(201);
		expect((await postAs(app, '203.0.113.3')).status).toBe(429);

		// trustProxy on: rightmost hop isolates clients behind the proxy
		const proxied = await createApp({
			config: defineConfig({ ...config, trustProxy: true }),
			db: openDb(':memory:'),
			captchaFetch: (async () => Response.json({ success: true })) as typeof fetch,
		});
		expect((await postAs(proxied, '198.51.100.1, 203.0.113.1', '10.0.0.1')).status).toBe(201);
		expect((await postAs(proxied, '198.51.100.1, 203.0.113.1', '10.0.0.1')).status).toBe(201);
		expect((await postAs(proxied, '198.51.100.1, 203.0.113.1', '10.0.0.1')).status).toBe(429);
		expect((await postAs(proxied, '198.51.100.1, 203.0.113.2', '10.0.0.1')).status).toBe(201);
	});

	it('can send without storing', async () => {
		expect((await submit('quiet', { name: 'a' })).body).toEqual({ id: null });
		expect(count('quiet')).toBe(0);
		await vi.waitFor(() => expect(mails).toHaveLength(1));
	});

	it('lets hooks refuse a submission and undo one', async () => {
		const refused = await submit('contact', { name: 'spam' });
		expect([refused.status, refused.body.reason]).toEqual([422, 'no thanks']);
		expect((await submit('contact', { name: 'broken' })).status).toBe(500);
		expect(count('contact')).toBe(0);
		expect(mails).toEqual([]);
	});

	it('queues the webhook', async () => {
		await send('POST', '/api/webhooks', { name: 'w', url: 'https://example.com/hook', events: ['form.submit'] }, admin);
		await submit('contact', { name: 'a' });
		expect(db.prepare('SELECT count(*) AS n FROM webhook_deliveries WHERE event = ?').get('form.submit')).toEqual({
			n: 1,
		});
	});

	it('deletes submissions past their retention', async () => {
		const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
		db.prepare(
			`INSERT INTO submissions (id, form, data, created_at) VALUES ('old', 'guarded', '{}', ?), ('kept', 'contact', '{}', ?)`,
		).run(old, old);
		// the purge runs when the server starts
		await createApp({ config, db });
		expect([count('guarded'), count('contact')]).toEqual([0, 1]);
	});

	it('shows submissions to editors only, with filters, CSV and deleting', async () => {
		const invite = async (email: string, role: string) => {
			const { token } = (await send('POST', '/api/users/invites', { email, role }, admin)).body;
			return (await send('POST', `/api/auth/invite/${token}`, { password: 'correct horse' })).body.token as string;
		};
		const [editor, author] = [await invite('e@example.com', 'editor'), await invite('a@example.com', 'author')];
		await submit('contact', { name: 'Ann', message: 'He said "hi", then left' });
		await submit('contact', { name: '=1+1', people: 5 });

		expect((await send('GET', '/api/forms')).status).toBe(401);
		expect((await send('GET', '/api/forms', undefined, author)).status).toBe(403);
		expect((await send('GET', '/api/forms', undefined, editor)).body[0]).toMatchObject({ slug: 'contact', count: 2 });

		expect((await list('?where[people][gt]=4')).docs.map((d: any) => d.name)).toEqual(['=1+1']);
		expect((await list('?sort=name')).docs.map((d: any) => d.name)).toEqual(['=1+1', 'Ann']);
		expect(
			(await send('GET', '/api/forms/contact/submissions?where[updatedAt][gt]=2020-01-01', undefined, admin)).status,
		).toBe(400);
		const csv = await list('?format=csv&sort=name');
		expect(csv.split('\r\n')[0]).toBe('id,createdAt,name,email,message,people,news');
		expect(csv).toContain(",'=1+1,");
		expect(csv).toContain('"He said ""hi"", then left"');

		const [first] = (await list()).docs;
		expect((await send('DELETE', `/api/forms/contact/submissions/${first.id}`, undefined, editor)).status).toBe(204);
		expect((await send('GET', `/api/forms/contact/submissions/${first.id}`, undefined, editor)).status).toBe(404);
		expect(count('contact')).toBe(1);
	});
});

describe('a form with a field called site', () => {
	it('keeps that field and the site it was sent to apart', async () => {
		const both = defineConfig({
			sites: [{ name: 'main' }, { name: 'shop' }],
			collections: [],
			forms: [{ slug: 'claim', fields: [{ name: 'site', type: 'text' }] }],
		});
		app = await createApp({ config: both, db: openDb(':memory:') });
		admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token;
		expect((await send('POST', '/api/forms/claim?site=shop', { site: 'typed' })).status).toBe(201);
		const rows = await send('GET', '/api/forms/claim/submissions?site=shop', undefined, admin);
		expect(rows.body.docs[0]).toMatchObject({ site: 'typed', submissionSite: 'shop' });
		const csv = await send('GET', '/api/forms/claim/submissions?site=shop&format=csv', undefined, admin);
		expect(csv.body.split('\r\n')[0]).toBe('id,createdAt,submissionSite,site');
	});
});
