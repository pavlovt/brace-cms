import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, type Automation, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { Hono } from 'hono';
import { createAutomations, holds, render, slotOf } from './automations.ts';
import { openDb } from './db.ts';
import type { Message } from './email.ts';

const base: Config = {
	email: { from: 'site@example.com', smtp: { host: 'mail.example.com' } },
	automationTargets: { hosts: ['hooks.example.com'], emails: ['boss@example.com'] },
	forms: [{ slug: 'contact', fields: [{ name: 'name', type: 'text' }] }],
	roles: { writer: { collections: { posts: ['read', 'create', 'update'] } } },
	collections: [
		{
			slug: 'posts',
			workflow: { stages: [{ name: 'draft' }, { name: 'review' }, { name: 'ready' }] },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'price', type: 'number' },
				{ name: 'note', type: 'text' },
			],
		},
		{
			slug: 'tasks',
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'about', type: 'text' },
			],
		},
	],
};

let db: ReturnType<typeof openDb>;
let app: Awaited<ReturnType<typeof createApp>>;
let admin: string;
let mails: Message[];
let calls: { url: string; headers: Record<string, string>; body: any }[];

const send = async (method: string, path: string, body?: unknown, token = admin) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};

const start = async (automations: Automation[] = [], more: Partial<Config> = {}) => {
	app = await createApp({
		config: defineConfig({ ...base, ...more, automations }),
		db,
		sendEmail: async (_, message) => void mails.push(message),
		webhookFetch: (async (url: string, init: RequestInit) => {
			calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
			return new Response('ok');
		}) as typeof fetch,
	});
};

const setup = async (automations: Automation[] = [], more: Partial<Config> = {}) => {
	db = openDb(':memory:');
	mails = [];
	calls = [];
	admin = '';
	await start(automations, more);
	admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
};

/** Runs go after the request that started them. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const runs = () =>
	db
		.prepare('SELECT automation_id AS id, status, log, trigger FROM automation_runs ORDER BY automation_runs.id')
		.all() as {
		id: string;
		status: string;
		log: string;
		trigger: string;
	}[];
const names = () => runs().map((r) => r.id.replace('config:', ''));
const post = async (data: object = {}) =>
	(await send('POST', '/api/posts', { title: 'Hello', ...data })).body.id as string;

const mailOn = (name: string, on: Automation['on'], more: Partial<Automation> = {}): Automation => ({
	name,
	as: 'editor',
	on,
	do: [{ email: { to: 'boss@example.com', subject: name, text: 'x' } }],
	...more,
});

afterEach(() => vi.useRealTimers());

describe('conditions and placeholders', () => {
	it('compare as where does', () => {
		expect(holds('text', 'contains', 'Hello World', 'world')).toBe(true);
		expect(holds('text', 'ne', undefined, 'a')).toBe(true);
		expect(holds('number', 'gt', undefined, 1)).toBe(false);
		expect(holds('select', 'nin', undefined, ['a'])).toBe(true);
		expect(holds('text', 'exists', '', true)).toBe(false);
		expect(holds('ids', 'contains', ['a', 'b'], 'b')).toBe(true);
		expect(holds('datetime', 'eq', '2026-01-01T10:00:00.000Z', '2026-01-01T12:00:00+02:00')).toBe(true);
	});

	it('keep the type of a lone placeholder, and leave out what is missing', () => {
		const values = { entry: { price: 5, title: 'T' } };
		expect(render({ a: '{{entry.price}}', b: ['{{entry.title}}: {{entry.price}}{{entry.nope}}'] }, values)).toEqual({
			a: 5,
			b: ['T: 5'],
		});
		expect(render('{{entry.__proto__}}', values)).toBe('');
	});

	it('finds the start of the newest slot', () => {
		const now = new Date('2026-03-11T10:30:00Z'); // a Wednesday
		expect(slotOf({ event: 'schedule', every: 'hour' }, now)).toBe('2026-03-11T10:00:00.000Z');
		expect(slotOf({ event: 'schedule', every: 'day', at: '11:00' }, now)).toBe('2026-03-10T11:00:00.000Z');
		expect(slotOf({ event: 'schedule', every: 'week', at: '08:00' }, now)).toBe('2026-03-09T08:00:00.000Z');
	});
});

describe('automations', () => {
	it('limited to a site runs for a form sent to that site', async () => {
		await setup([mailOn('sent', { event: 'form.submitted', form: 'contact' }, { sites: ['shop'] })], {
			sites: [{ name: 'main' }, { name: 'shop' }],
		});
		await send('POST', '/api/forms/contact?site=main', { name: 'Ann' }, '');
		await settle();
		expect(mails.length).toBe(0);
		await send('POST', '/api/forms/contact?site=shop', { name: 'Bo' }, '');
		await settle();
		expect(mails.length).toBe(1);
	});

	it('start once for each thing that happens, and not for an autosave', async () => {
		await setup([
			mailOn('created', { event: 'entry.created', collection: 'posts' }),
			mailOn('updated', { event: 'entry.updated', collection: 'posts' }),
			mailOn('staged', { event: 'stage.changed', collection: 'posts' }),
			mailOn('published', { event: 'entry.published', collection: 'posts' }),
			mailOn('unpublished', { event: 'entry.unpublished', collection: 'posts' }),
			mailOn('deleted', { event: 'entry.deleted', collection: 'posts' }),
			mailOn('released', { event: 'release.published' }),
			mailOn('sent', { event: 'form.submitted', form: 'contact' }),
		]);
		const id = await post();
		await send('PATCH', `/api/posts/${id}?autosave=1`, { note: 'a' });
		await send('PATCH', `/api/posts/${id}`, { note: 'b' });
		await send('POST', `/api/posts/${id}/stage`, { stage: 'ready' });
		await send('POST', `/api/posts/${id}/publish`);
		await send('POST', `/api/posts/${id}/unpublish`);
		await send('DELETE', `/api/posts/${id}`);
		const other = await post();
		const release = (await send('POST', '/api/releases', { name: 'Spring' })).body.id;
		await send('POST', `/api/posts/${other}/stage`, { stage: 'ready' });
		await send('POST', `/api/releases/${release}/items`, { collection: 'posts', id: other, action: 'publish' });
		expect((await send('POST', `/api/releases/${release}/publish`)).status).toBe(200);
		await send('POST', '/api/forms/contact', { name: 'Ann' }, '');
		await settle();
		const count = (name: string) => names().filter((n) => n === name).length;
		expect(
			['created', 'updated', 'staged', 'published', 'unpublished', 'deleted', 'released', 'sent'].map(count),
		).toEqual([2, 1, 2, 2, 1, 1, 1, 1]);
		expect(runs().every((r) => r.status === 'success')).toBe(true);
		expect(mails.length).toBe(runs().length);
		// what was sent isn't kept with the finished run
		expect(runs().at(-1)!.trigger).not.toContain('Ann');
		const audit = (await send('GET', '/api/audit?action=automation.run')).body;
		expect(audit.total).toBe(runs().length);
	});

	it('keeps to the conditions', async () => {
		const on = { event: 'entry.updated', collection: 'posts' } as const;
		await setup([
			mailOn('dear', on, { if: { price: { gt: 10 }, title: { contains: 'hel' } } }),
			mailOn('repriced', on, { changed: ['price'] }),
			mailOn('by-writer', on, { roles: ['writer'] }),
			mailOn('off', on, { enabled: false }),
		]);
		const id = await post({ price: 5 });
		await send('PATCH', `/api/posts/${id}`, { note: 'a' });
		await settle();
		expect(names()).toEqual([]);
		await send('PATCH', `/api/posts/${id}`, { price: 20 });
		await settle();
		expect(names()).toEqual(['dear', 'repriced']);
	});

	it('emails the users of a role and calls webhooks with what happened', async () => {
		await setup([
			{
				name: 'tell',
				as: 'editor',
				on: { event: 'entry.created', collection: 'posts' },
				do: [
					{ email: { to: 'role:admin', subject: 'New: {{entry.title}}', text: 'By {{user.email}}' } },
					{ webhook: { url: 'https://hooks.example.com/a', body: { text: '{{entry.title}}' } } },
					{ webhook: { url: 'https://hooks.example.com/b' } },
				],
			},
		]);
		const id = await post({ title: 'Two\nlines' });
		await settle();
		expect(mails[0]).toMatchObject({
			to: ['admin@example.com'],
			subject: 'New: Two lines',
			text: 'By admin@example.com',
		});
		expect(calls[0]).toMatchObject({ url: 'https://hooks.example.com/a', body: { text: 'Two\nlines' } });
		expect(calls[0].headers).not.toHaveProperty('x-brace-signature');
		expect(calls[1].body).toMatchObject({
			automation: 'tell',
			event: 'entry.created',
			id,
			entry: { title: 'Two\nlines' },
		});
		const [run] = (await send('GET', '/api/automations/config:tell/runs')).body;
		expect(run.log.map((l: { action: string; ok: boolean }) => [l.action, l.ok])).toEqual([
			['email', true],
			['webhook', true],
			['webhook', true],
		]);
		const deliveries = (await send('GET', '/api/webhooks/automation:config:tell/deliveries')).body;
		expect(deliveries.map((d: { status: string }) => d.status)).toEqual(['success', 'success']);
	});

	it('changes content as its role, and stops where the role may not', async () => {
		await setup([
			{
				name: 'finish',
				as: 'editor',
				on: { event: 'stage.changed', collection: 'posts' },
				if: { stage: { eq: 'ready' } },
				do: [
					{ set: { note: 'was {{from}}' } },
					{ publish: true },
					{ create: { collection: 'tasks', data: { about: '{{entry.id}}' } } },
				],
			},
			{
				name: 'try',
				as: 'writer',
				on: { event: 'stage.changed', collection: 'posts' },
				if: { stage: { eq: 'review' } },
				do: [{ set: { note: 'seen' } }, { publish: true }, { set: { note: 'never' } }],
			},
		]);
		const id = await post();
		await send('POST', `/api/posts/${id}/stage`, { stage: 'review' });
		await settle();
		const draft = async () => (await send('GET', `/api/posts/${id}?draft=1`)).body;
		expect(runs()[0].status).toBe('failed');
		expect(JSON.parse(runs()[0].log).at(-1)).toMatchObject({ action: 'publish', ok: false });
		expect((await draft()).note).toBe('seen');

		await send('POST', `/api/posts/${id}/stage`, { stage: 'ready' });
		await settle();
		expect(runs()[1].status).toBe('success');
		expect(await draft()).toMatchObject({ note: 'was review', status: 'published' });
		expect((await send('GET', '/api/tasks?draft=1')).body.docs[0].about).toBe(id);
		const audit = (await send('GET', '/api/audit?action=entry.update')).body.docs;
		expect(JSON.stringify(audit)).toContain('Automation: finish');
	});

	it('does not set off others unless told to, and never goes on for ever', async () => {
		const again = (chain: boolean): Automation => ({
			name: 'again',
			as: 'editor',
			chain,
			on: { event: 'entry.created', collection: 'tasks' },
			do: [{ create: { collection: 'tasks', data: { title: 'more' } } }],
		});
		for (const [chain, tasks] of [
			[false, 2],
			[true, 4],
		] as const) {
			await setup([again(chain)]);
			await send('POST', '/api/tasks', { title: 'first' });
			await settle();
			expect((await send('GET', '/api/tasks?draft=1')).body.total).toBe(tasks);
		}
	});

	it('runs what was waiting when the app starts again', async () => {
		await setup([mailOn('later', { event: 'entry.created', collection: 'posts' })]);
		db.prepare(
			"INSERT INTO automation_runs (automation_id, source, trigger, status, step, log, created_at) VALUES ('config:later', 'config', ?, 'pending', 0, '[]', ?)",
		).run(
			JSON.stringify({ event: 'entry.created', collection: 'posts', id: 'x', site: null, user: null, depth: 1 }),
			new Date().toISOString(),
		);
		await start([mailOn('later', { event: 'entry.created', collection: 'posts' })]);
		await settle();
		expect(runs().map((r) => r.status)).toEqual(['success']);
		expect(mails.length).toBe(1);
	});

	it('runs on a schedule, once for what was missed', async () => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		vi.setSystemTime(new Date('2026-03-11T10:30:00Z'));
		await setup([mailOn('hourly', { event: 'schedule', every: 'hour' })]);
		await settle();
		expect(runs()).toEqual([]);
		vi.setSystemTime(new Date('2026-03-11T14:00:10Z'));
		await vi.advanceTimersByTimeAsync(60_000);
		await settle();
		await vi.advanceTimersByTimeAsync(60_000);
		await settle();
		expect(runs().map((r) => r.status)).toEqual(['success']);
	});
});

describe('/api/automations', () => {
	const made: Automation = {
		name: 'made',
		as: 'editor',
		on: { event: 'manual', collection: 'posts' },
		if: { price: { gt: 1 } },
		do: [{ set: { note: 'by hand' } }, { email: { to: 'boss@example.com', subject: '{{entry.title}}', text: 'x' } }],
	};

	it('lets admins make, try, change, export and delete them', async () => {
		await setup([mailOn('fixed', { event: 'entry.deleted', collection: 'posts' })]);
		expect((await send('POST', '/api/automations', { ...made, name: 'Fixed' })).body.issues[''][0]).toMatch(/already/);
		const evil = { ...made, do: [{ webhook: { url: 'https://evil.com/' } }] };
		expect((await send('POST', '/api/automations', evil)).status).toBe(400);
		const created = await send('POST', '/api/automations', made);
		expect(created.status).toBe(201);
		const id = created.body.id;
		expect((await send('GET', '/api/automations')).body.map((a: { readOnly: boolean }) => a.readOnly)).toEqual([
			true,
			false,
		]);
		expect((await send('PATCH', '/api/automations/config:fixed', made)).status).toBe(409);
		expect((await send('GET', `/api/automations/${id}/export`)).body).toEqual(made);

		const entry = await post({ price: 5 });
		const tried = (await send('POST', '/api/automations/test', { automation: id, id: entry })).body;
		expect(tried.conditions).toEqual([{ name: 'price gt 1', ok: true }]);
		expect(tried.actions[1]).toMatchObject({ type: 'email', allowed: true, rendered: { subject: 'Hello' } });
		const asWriter = { ...made, as: 'writer', do: [{ publish: true }] };
		expect(
			(await send('POST', '/api/automations/test', { automation: asWriter, id: entry })).body.actions[0].allowed,
		).toBe(false);
		await settle();
		expect(runs()).toEqual([]);

		// a stored one is checked again when it runs
		db.prepare('UPDATE automations SET definition = ?').run(JSON.stringify({ ...made, do: evil.do }));
		await send('POST', `/api/automations/${id}/run`, { id: entry });
		await settle();
		expect(runs()[0].status).toBe('failed');
		expect(calls).toEqual([]);

		expect((await send('PATCH', `/api/automations/${id}`, made)).status).toBe(200);
		expect((await send('DELETE', `/api/automations/${id}`)).status).toBe(204);
		expect(runs()).toEqual([]);
	});

	it('lets whoever may change an entry run a manual one, and nothing else', async () => {
		await setup();
		const id = (await send('POST', '/api/automations', made)).body.id;
		const invite = (await send('POST', '/api/users/invites', { email: 'w@example.com', role: 'writer' })).body;
		const code = invite.token ?? invite.url.split('/').at(-1);
		const writer = (await send('POST', `/api/auth/invite/${code}`, { password: 'correct horse' }, '')).body.token;
		const entry = await post({ price: 0 });
		expect((await send('GET', '/api/automations', undefined, writer)).status).toBe(403);
		expect((await send('GET', '/api/automations', undefined, '')).status).toBe(401);
		expect((await send('GET', '/api/automations/manual?collection=posts', undefined, writer)).body).toEqual([
			{ id, name: 'made' },
		]);
		expect((await send('GET', '/api/automations/manual?collection=tasks', undefined, writer)).status).toBe(403);
		expect((await send('POST', `/api/automations/${id}/run`, { id: entry }, writer)).body.failing).toEqual([
			'price gt 1',
		]);
		await send('PATCH', `/api/posts/${entry}`, { price: 5 });
		expect((await send('POST', `/api/automations/${id}/run`, { id: entry }, writer)).status).toBe(202);
		await settle();
		expect(runs()[0].status).toBe('success');
		expect((await send('GET', `/api/posts/${entry}?draft=1`)).body.note).toBe('by hand');
	});
});

describe('the purge action', () => {
	const purge = { provider: 'url' as const, url: 'http://localhost:9/purge' };
	const cached: Partial<Config> = {
		cache: { purge },
		roles: { ...base.roles, cdn: { collections: {}, cache: true } },
	};
	const purging = (action: object, more: Partial<Automation> = {}): Automation => ({
		name: 'purging',
		as: 'admin',
		on: { event: 'entry.created', collection: 'posts' },
		do: [{ purge: action as never }],
		...more,
	});
	/** The tags of each purge delivery that touches `marker`, as the automation's are the only ones that do. */
	const deliveries = (marker: string) =>
		(db.prepare("SELECT payload FROM webhook_deliveries WHERE event = 'cache.purge' ORDER BY id").all() as any[])
			.map((row) => (JSON.parse(row.payload).tags as string[]).sort())
			.filter((tags) => tags.includes(marker));

	it('queues one delivery with the tags, the collections as theirs and the placeholders filled in', async () => {
		await setup([purging({ tags: ['entry:posts:{{entry.id}}', 'brace'], collections: ['tasks'] })], cached);
		const id = await post();
		await settle();
		expect(runs().map((r) => r.status)).toEqual(['success']);
		expect(deliveries('brace')).toEqual([['brace', 'collection:tasks', `entry:posts:${id}`, 'list:tasks'].sort()]);
		const [run] = (await send('GET', '/api/automations/config:purging/runs')).body;
		expect(run.log).toEqual([{ action: 'purge', ok: true, delivery: expect.any(Number) }]);
		expect(calls[0]).toMatchObject({
			url: 'http://localhost:9/purge',
			body: { tags: expect.arrayContaining(['brace']) },
		});
	});

	it('fails the run, and stops its other actions, when a filled in tag is not a safe one', async () => {
		await setup(
			[
				purging(
					{ tags: ['title:{{entry.title}}'] },
					{
						do: [
							{ purge: { tags: ['title:{{entry.title}}'] } },
							{ email: { to: 'boss@example.com', subject: 'x', text: 'x' } },
						],
					},
				),
				mailOn('other', { event: 'entry.created', collection: 'posts' }),
			],
			cached,
		);
		await post({ title: 'Two words, and a comma' });
		await settle();
		expect(runs().map((r) => [r.id, r.status])).toEqual([
			['config:purging', 'failed'],
			['config:other', 'success'],
		]);
		expect(JSON.parse(runs()[0].log)).toEqual([
			{ action: 'purge', ok: false, error: '"title:Two words, and a comma" is not a cache tag' },
		]);
		expect(deliveries('brace')).toEqual([]);
		expect(db.prepare("SELECT 1 FROM webhook_deliveries WHERE event = 'cache.purge'").all()).toEqual([]);
		expect(mails.length).toBe(1);
	});

	it('is refused when it is saved, unless the config has a purge and the tags are safe', async () => {
		const made = purging({ tags: ['brace'] });
		await setup([], {});
		const refused = await send('POST', '/api/automations', made);
		expect(refused.status).toBe(400);
		expect(refused.body.issues[''][0]).toBe('do[0]: purge needs cache.purge in the config');
		await setup([], cached);
		expect((await send('POST', '/api/automations', purging({ tags: ['a b'] }))).body.issues[''][0]).toMatch(
			/is not a cache tag/,
		);
		expect((await send('POST', '/api/automations', purging({ collections: ['constructor'] }))).status).toBe(400);
		expect((await send('POST', '/api/automations', purging({}))).body.issues[''][0]).toMatch(/tags or collections/);
		const saved = await send('POST', '/api/automations', made);
		expect(saved.status).toBe(201);
		expect((await send('PATCH', `/api/automations/${saved.body.id}`, purging({ collections: ['nope'] }))).status).toBe(
			400,
		);
	});

	it('runs as a role that may purge, and shows in a test that others may not', async () => {
		await setup([], cached);
		const entry = await post();
		const tried = async (as: string) =>
			(
				await send('POST', '/api/automations/test', {
					automation: purging({ collections: ['posts'] }, { as }),
					id: entry,
				})
			).body.actions[0];
		expect(await tried('admin')).toMatchObject({
			type: 'purge',
			allowed: true,
			rendered: { tags: ['collection:posts', 'list:posts'] },
		});
		expect(await tried('cdn')).toMatchObject({ allowed: true });
		expect(await tried('editor')).toMatchObject({
			allowed: false,
			reason: 'the role "editor" may not purge the cache',
		});
		expect(await tried('writer')).toMatchObject({ allowed: false });
		// a stored one is checked when it runs, and nothing is queued for a role that may not
		const id = (
			await send(
				'POST',
				'/api/automations',
				purging({ tags: ['brace'] }, { as: 'cdn', on: { event: 'manual', collection: 'posts' } }),
			)
		).body.id;
		db.prepare("UPDATE automations SET definition = json_set(definition, '$.as', ?) WHERE id = ?").run('editor', id);
		await send('POST', `/api/automations/${id}/run`, { id: entry });
		await settle();
		expect(runs()[0].status).toBe('failed');
		expect(JSON.parse(runs()[0].log)[0].error).toMatch(/may not purge/);
		expect(deliveries('brace')).toEqual([]);
	});

	it('fails when the config has no purge any more, and says so', async () => {
		await setup([], {});
		const entry = await post();
		const id = 'stored';
		const definition = purging({ tags: ['brace'] }, { on: { event: 'manual', collection: 'posts' } });
		db.prepare(
			'INSERT INTO automations (id, definition, created_by, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
		).run(id, JSON.stringify(definition), '2026-01-01', '2026-01-01');
		await send('POST', `/api/automations/${id}/run`, { id: entry });
		await settle();
		expect(runs()[0].status).toBe('failed');
		expect(JSON.parse(runs()[0].log)).toEqual([
			{ action: 'start', ok: false, error: 'do[0]: purge needs cache.purge in the config' },
		]);
	});

	describe("with the app's parts stubbed", () => {
		const make = (over: Partial<Parameters<typeof createAutomations>[1]> = {}, list: Automation[] = []) => {
			db = openDb(':memory:');
			const sent: string[] = [];
			const automations = createAutomations(db, {
				config: defineConfig({ ...base, ...cached, automations: list }),
				mail: (message) => void sent.push(message.subject),
				enqueueWebhook: () => 1,
				call: async () => new Response('{}'),
				entry: () => undefined,
				mayRun: async () => true,
				roleMay: () => true,
				audit: () => {},
				mayPurge: (role) => role === 'admin',
				purge: () => [7],
				...over,
			});
			return { automations, sent };
		};
		const created = {
			event: 'entry.created',
			collection: 'posts',
			id: 'p1',
			entry: { title: 'T' },
			site: null,
			user: null,
		} as const;

		it('refuses a definition saved by a user whose role may not purge', async () => {
			const { automations } = make();
			for (const [role, status] of [
				['admin', 201],
				['editor', 400],
				['nobody', 400],
			] as const) {
				const api = new Hono();
				api.use('*', async (c, next) => {
					c.set('principal' as never, { type: 'user', user: { id: 'u1', email: 'u@example.com', role } } as never);
					await next();
				});
				api.post('/', automations.handlers.postRoot);
				const name = `by ${role}`;
				const res = await api.request('/', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ ...purging({ tags: ['brace'] }), name }),
				});
				expect(res.status).toBe(status);
				if (status === 400) expect(((await res.json()) as any).issues[''][0]).toMatch(/cache permission/);
				// other actions are not affected
				const mail = await api.request('/', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ ...mailOn(`mail ${role}`, { event: 'entry.created', collection: 'posts' }) }),
				});
				expect(mail.status).toBe(201);
			}
			// the refused one was not saved
			expect(db.prepare('SELECT COUNT(*) AS n FROM automations').get()).toEqual({ n: 4 });
		});

		it('records a purge that could not be queued as a failed run and carries on with the others', async () => {
			const { automations, sent } = make(
				{
					purge: () => {
						throw new Error('the queue is down');
					},
				},
				[
					purging({ tags: ['brace'] }, { do: [{ purge: { tags: ['brace'] } }, mailOn('x', created).do[0]] }),
					mailOn('other', created),
				],
			);
			automations.trigger(created);
			await settle();
			expect(runs().map((r) => [r.id, r.status])).toEqual([
				['config:purging', 'failed'],
				['config:other', 'success'],
			]);
			expect(JSON.parse(runs()[0].log)).toEqual([{ action: 'purge', ok: false, error: 'the queue is down' }]);
			expect(sent).toEqual(['other']);
		});
	});
});
