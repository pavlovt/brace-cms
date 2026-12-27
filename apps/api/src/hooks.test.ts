import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	defineConfig,
	type Collection,
	type CollectionHooks,
	type Endpoint,
	type HookContext,
	type Module,
} from '@brace-cms/schema';
import config from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { runHook } from './hooks.ts';

let app: Awaited<ReturnType<typeof createApp>>;
let db: DatabaseSync;
let token: string;
let sent: string[];

const send = (method: string, path: string, body?: unknown, as: string = token) =>
	app.request(path, {
		method,
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(as ? { authorization: `Bearer ${as}` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const json = async (path: string) => (await send('GET', path)).json();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

const admin = { email: 'admin@example.com', password: 'correct horse' };

/** The example config, with hooks on posts, a hidden field on them and a review workflow. */
async function start(hooks: CollectionHooks = {}, endpoints: Endpoint[] = [], modules: Module[] = []) {
	const custom = defineConfig({
		...config,
		endpoints,
		modules,
		collections: config.collections.map((collection): Collection => {
			if (collection.slug !== 'posts') return { ...collection, hooks: collection.single ? hooks : undefined };
			return {
				...collection,
				hooks,
				fields: [...collection.fields, { name: 'secret', type: 'text', access: { read: () => false } }],
				workflow: { stages: [{ name: 'draft' }, { name: 'approved' }] },
			};
		}),
	});
	db = openDb(':memory:');
	const webhookFetch = (async (_url: string, init: RequestInit) => {
		sent.push(JSON.parse(String(init.body)).event);
		return new Response(null, { status: 200 });
	}) as unknown as typeof fetch;
	app = await createApp({ config: custom, db, webhookFetch });
	token = '';
	token = ((await (await send('POST', '/api/auth/setup', admin)).json()) as { token: string }).token;
	const events = ['entry.publish', 'entry.unpublish', 'entry.delete', 'entry.stage'];
	await send('POST', '/api/webhooks', { name: 'Site', url: 'https://example.com/hook', events });
}

/** A post written before the hooks under test matter: they only act on what they look for. */
const post = async (title: string) => {
	const res = await send('POST', '/api/posts', { title });
	expect(res.status, await res.clone().text()).toBe(201);
	return (await res.json()) as { id: string; title: string };
};
const approve = (id: string) => send('POST', `/api/posts/${id}/stage`, { stage: 'approved' });
const draftOf = (id: string) => json(`/api/posts/${id}?draft=1`);
const versions = (id: string) => json(`/api/posts/${id}/versions`) as Promise<{ kind: string; author: string }[]>;
const audit = async () =>
	(await json('/api/audit?limit=100')).docs as {
		action: string;
		entryId: string;
		actor: { type: string; name: string };
	}[];
const rows = () =>
	(db.prepare("SELECT COUNT(*) AS n FROM entries WHERE collection = 'posts'").get() as { n: number }).n;

beforeEach(() => {
	sent = [];
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('runHook', () => {
	it('catches a throw, and aborts the signal when time is up', async () => {
		const thrown = await runHook(50, () => {
			throw new Error('no');
		});
		expect(thrown).toMatchObject({ ok: false });
		let signal!: AbortSignal;
		const slow = await runHook(20, (s) => {
			signal = s;
			return new Promise(() => {});
		});
		expect(slow.ok).toBe(false);
		expect(signal.aborted).toBe(true);
	});
});

describe('before hooks', () => {
	it('change the data, which is stored and versioned, lowest priority first', async () => {
		const add = (mark: string, priority?: number) => ({
			name: mark,
			priority,
			handler: ({ data }: { data: Record<string, unknown> }) => ({ ...data, title: `${data.title}${mark}` }),
		});
		await start({ beforeChange: [add('c', 200), add('b'), add('a', 50)] });
		const made = await post('x');
		expect(made.title).toBe('xabc');
		expect((await draftOf(made.id)).title).toBe('xabc');
		expect(await versions(made.id)).toHaveLength(1);
	});

	it('cancel the change, leaving no trace of it', async () => {
		await start({
			beforeChange: [{ name: 'guard', onError: 'continue', handler: ({ cancel }) => cancel('Not today') }],
		});
		const res = await send('POST', '/api/posts', { title: 'x' });
		expect(res.status).toBe(422);
		expect(await res.json()).toMatchObject({ error: 'cancelled', reason: 'Not today', hook: 'guard' });
		await wait(20);
		expect(rows()).toBe(0);
		expect(sent).toEqual([]);
		expect((await audit()).filter((row) => row.action.startsWith('entry.'))).toEqual([]);
	});

	it('have their data checked like a request', async () => {
		await start({ beforeChange: [({ data }) => ({ ...data, title: '' })] });
		const res = await send('POST', '/api/posts', { title: 'x' });
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: 'invalid', issues: { title: expect.anything() } });
		expect(rows()).toBe(0);
	});

	it('stop the change when they fail or take too long, unless told to continue', async () => {
		await start({ beforeChange: [{ name: 'slow', timeout: 50, handler: () => new Promise<void>(() => {}) }] });
		const res = await send('POST', '/api/posts', { title: 'x' });
		expect(res.status).toBe(500);
		expect(await res.json()).toMatchObject({ error: 'hook_failed', hook: 'slow', saved: false });
		expect(rows()).toBe(0);

		await start({
			beforeChange: [
				{
					onError: 'continue',
					handler: () => {
						throw new Error('no');
					},
				},
			],
		});
		expect((await post('y')).title).toBe('y');
	});

	it('refuse with a conflict when the entry changes while they run', async () => {
		await start({
			beforeChange: [
				async ({ data, id, ctx }) => {
					if (data.title === 'race') await ctx.content.update('posts', id, { title: 'other' });
				},
			],
		});
		const { id } = await post('x');
		const res = await send('PATCH', `/api/posts/${id}`, { title: 'race' });
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ error: 'conflict' });
		expect((await draftOf(id)).title).toBe('other');
	});

	it('run for autosaves, restores, publishing, stages and singletons', async () => {
		const seen: string[] = [];
		await start({
			beforeChange: [
				({ collection, operation, autosave }) => void seen.push(`${collection} ${operation}${autosave ? ' auto' : ''}`),
			],
		});
		const { id } = await post('x');
		await send('PATCH', `/api/posts/${id}?autosave=1`, { title: 'y' });
		const history = (await json(`/api/posts/${id}/versions`)) as { id: number }[];
		await send('POST', `/api/posts/${id}/versions/${history.at(-1)!.id}/restore`);
		await approve(id);
		await send('POST', `/api/posts/${id}/publish`);
		await send('POST', `/api/posts/${id}/unpublish`);
		await send('PATCH', '/api/settings', { siteName: 'Site' });
		expect(seen).toEqual([
			'posts create',
			'posts update auto',
			'posts restore',
			'posts stage',
			'posts publish',
			'posts unpublish',
			'settings create',
		]);
	});
});

describe('after hooks', () => {
	const boom = () => {
		throw new Error('boom');
	};

	it('undo the change when they fail', async () => {
		let failing = '';
		await start({
			afterChange: [({ operation }) => void (operation === failing && boom())],
			afterDelete: [() => void (failing === 'delete' && boom())],
		});

		failing = 'create';
		const res = await send('POST', '/api/posts', { title: 'x' });
		expect(res.status).toBe(500);
		expect(await res.json()).toMatchObject({ error: 'hook_failed', saved: false });
		expect(rows()).toBe(0);

		failing = '';
		const { id } = await post('x');
		const before = await draftOf(id);
		failing = 'update';
		expect((await send('PATCH', `/api/posts/${id}`, { title: 'y' })).status).toBe(500);
		expect(await draftOf(id)).toEqual(before);
		expect(await versions(id)).toHaveLength(1);

		failing = '';
		await approve(id);
		const approved = await draftOf(id);
		failing = 'publish';
		expect((await send('POST', `/api/posts/${id}/publish`)).status).toBe(500);
		expect(await draftOf(id)).toEqual(approved);

		failing = 'delete';
		expect((await send('DELETE', `/api/posts/${id}`)).status).toBe(500);
		expect(await draftOf(id)).toEqual(approved);
		expect(await versions(id)).toHaveLength(1);
		await wait(20);
		expect(sent).toEqual(['entry.stage']);
	});

	it('keep the change when told to continue', async () => {
		await start({ afterChange: [{ onError: 'continue', handler: boom }] });
		await post('x');
		expect(rows()).toBe(1);
	});

	it('keep the change, and say so, when the entry changed meanwhile', async () => {
		await start({
			afterChange: [
				async ({ doc, id, ctx }) => {
					if (doc.title !== 'meddle') return;
					await ctx.content.update('posts', id, { title: 'meddled' });
					boom();
				},
			],
		});
		const { id } = await post('x');
		const res = await send('PATCH', `/api/posts/${id}`, { title: 'meddle' });
		expect(res.status).toBe(500);
		expect(await res.json()).toMatchObject({ error: 'hook_failed', saved: true });
		expect((await draftOf(id)).title).toBe('meddled');
		expect((await audit()).filter((row) => row.action === 'entry.update' && row.actor.type === 'user')).toHaveLength(1);
	});
});

describe('hooks without a request', () => {
	const refusePublish: CollectionHooks = {
		beforeChange: [
			{ name: 'guard', handler: ({ operation, cancel }) => void (operation === 'publish' && cancel('No')) },
		],
	};

	it('stop a scheduled publish, which is logged', async () => {
		await start(refusePublish);
		const { id } = await post('x');
		await approve(id);
		await send('POST', `/api/posts/${id}/schedule`, { action: 'publish', at: soon(100) });
		await vi.waitFor(async () => expect((await audit()).map((row) => row.action)).toContain('entry.publish_skipped'), {
			timeout: 5000,
		});
		expect((await send('GET', `/api/posts/${id}`, undefined, '')).status).toBe(404);
		expect(await json(`/api/posts/${id}/schedule`)).toEqual([]);
	});

	const releaseOf = async (titles: string[]) => {
		const release = (await (await send('POST', '/api/releases', { name: 'R' })).json()) as { id: string };
		const ids: string[] = [];
		for (const title of titles) {
			const { id } = await post(title);
			await approve(id);
			await send('POST', `/api/releases/${release.id}/items`, { collection: 'posts', id, action: 'publish' });
			ids.push(id);
		}
		return { release: release.id, ids };
	};

	it('stop a whole release when they cancel one entry of it', async () => {
		await start({
			beforeChange: [
				({ data, operation, cancel }) => void (operation === 'publish' && data.title === 'b' && cancel('No')),
			],
		});
		const { release, ids } = await releaseOf(['a', 'b']);
		const res = await send('POST', `/api/releases/${release}/publish`);
		expect(res.status).toBe(422);
		expect(await json(`/api/releases/${release}`)).toMatchObject({ status: 'open' });
		expect((await send('GET', `/api/posts/${ids[0]}`, undefined, '')).status).toBe(404);

		await send('POST', `/api/releases/${release}/schedule`, { at: soon(100) });
		await vi.waitFor(async () => expect((await audit()).map((row) => row.action)).toContain('release.publish_failed'), {
			timeout: 5000,
		});
		expect(await json(`/api/releases/${release}`)).toMatchObject({ status: 'open', scheduledAt: null });
	});

	it('reopen a release when an after hook fails', async () => {
		await start({
			afterChange: [
				({ doc, operation }) => {
					if (operation === 'publish' && doc.title === 'b') throw new Error('boom');
				},
			],
		});
		const { release, ids } = await releaseOf(['a', 'b']);
		const res = await send('POST', `/api/releases/${release}/publish`);
		expect(res.status).toBe(500);
		expect(await json(`/api/releases/${release}`)).toMatchObject({ status: 'open' });
		expect((await draftOf(ids[0])).status).toBe('draft');
		expect((await draftOf(ids[0])).stage).toBe('approved');
		await wait(20);
		expect(sent.filter((event) => event === 'entry.publish')).toEqual([]);
	});
});

describe('ctx', () => {
	it('writes as the hook, and sees what roles may not', async () => {
		let seen: unknown;
		await start({
			afterChange: [
				{
					name: 'note-it',
					handler: async ({ doc, operation, ctx }) => {
						if (operation !== 'create' || doc.title !== 'x') return;
						await ctx.content.create('posts', { title: 'from the hook', secret: 'kept' });
						seen = (await ctx.content.list('posts', { draft: true, where: { title: { eq: 'from the hook' } } })).docs;
					},
				},
			],
		});
		await post('x');
		expect(seen).toEqual([expect.objectContaining({ title: 'from the hook', secret: 'kept' })]);
		const { id } = (seen as { id: string }[])[0];
		expect(await versions(id)).toEqual([expect.objectContaining({ author: 'note-it' })]);
		expect((await audit()).find((row) => row.entryId === id)?.actor).toMatchObject({ type: 'system', name: 'note-it' });
	});

	it('stops a hook that keeps changing its own entry, undoing all of it', async () => {
		await start({
			afterChange: [
				async ({ id, doc, ctx }) => void (await ctx.content.update('posts', id, { title: `${doc.title}!` })),
			],
		});
		const res = await send('POST', '/api/posts', { title: 'x' });
		expect(res.status).toBe(500);
		expect(await res.json()).toMatchObject({ error: 'hook_failed', saved: false });
		expect(rows()).toBe(0);
	});

	it('can’t be used after the hook has timed out', async () => {
		let late: Promise<unknown> | undefined;
		await start({
			afterChange: [
				{
					timeout: 20,
					onError: 'continue',
					handler: ({ ctx }) => {
						late = wait(40).then(() => ctx.content.list('posts'));
						late.catch(() => {});
						return late;
					},
				},
			],
		});
		await post('x');
		await expect(late).rejects.toThrow(/after it finished or timed out/);
	});
});

describe('endpoints', () => {
	const endpoints: Endpoint[] = [
		{ method: 'GET', path: '/hello/:name', access: 'public', handler: ({ params }) => ({ hello: params.name }) },
		{ method: 'GET', path: '/mine', handler: ({ user }) => ({ email: user?.email }) },
		{ method: 'GET', path: '/nobody', access: () => false, handler: () => 'never' },
		{ method: 'GET', path: '/raw', access: 'public', handler: () => new Response('text', { status: 418 }) },
		{
			method: 'POST',
			path: '/quick-post',
			handler: async ({ request, ctx }) => {
				const { title } = (await request.json()) as { title: string };
				await ctx.content.create('posts', { title }, { publish: false });
			},
		},
	];

	it('answer under /api, for who they let in', async () => {
		await start({}, endpoints);
		expect(await (await send('GET', '/api/hello/you', undefined, '')).json()).toEqual({ hello: 'you' });
		expect((await send('GET', '/api/mine', undefined, '')).status).toBe(401);
		expect(await json('/api/mine')).toEqual({ email: admin.email });
		expect((await send('GET', '/api/nobody')).status).toBe(403);
		expect((await send('GET', '/api/raw', undefined, '')).status).toBe(418);
	});

	it('change content through ctx, which is logged', async () => {
		await start({}, endpoints);
		expect((await send('POST', '/api/quick-post', { title: 'Quick' })).status).toBe(204);
		expect(rows()).toBe(1);
		const created = (await audit()).find((row) => row.action === 'entry.create');
		expect(created?.actor).toMatchObject({ type: 'system', name: 'POST /api/quick-post' });
	});

	it('are not part of what the collections list says', async () => {
		await start({ afterChange: [() => {}] });
		for (const collection of await json('/api/collections')) expect(collection).not.toHaveProperty('hooks');
	});
});

describe('modules', () => {
	/** Runs `use` in an endpoint of a module with these permissions; the error it threw, or "ok". */
	const attempt = async (module: Partial<Module>, use: (ctx: HookContext) => Promise<unknown>) => {
		await start(
			{},
			[],
			[
				{
					name: 'probe',
					...module,
					endpoints: [
						{
							method: 'POST',
							path: '/probe',
							handler: async ({ ctx }) => {
								try {
									await use(ctx);
									return { said: 'ok' };
								} catch (e) {
									return { said: (e as Error).message };
								}
							},
						},
					],
				},
			],
		);
		return ((await (await send('POST', '/api/probe')).json()) as { said: string }).said;
	};

	it('give ctx only what they list', async () => {
		const create = (publish?: boolean) => (ctx: HookContext) =>
			ctx.content.create('authors', { name: 'a' }, { publish });
		expect(await attempt({}, (ctx) => ctx.content.list('posts'))).toBe(
			'module "probe" needs the "content:read" permission for ctx.content.list',
		);
		expect(await attempt({ permissions: ['content:read'] }, (ctx) => ctx.content.list('posts'))).toBe('ok');
		expect(await attempt({ permissions: ['content:read'] }, create())).toMatch(/"content:write"/);
		expect(await attempt({ permissions: ['content:write'] }, create())).toBe('ok');
		expect(await attempt({ permissions: ['content:write'] }, create(true))).toMatch(/"content:publish"/);
		expect(await attempt({ permissions: ['content:write', 'content:publish'] }, create(true))).toBe('ok');
		expect(await attempt({ permissions: ['content:write'] }, (ctx) => ctx.content.publish('posts', 'x'))).toMatch(
			/"content:publish"/,
		);
		expect(await attempt({ permissions: ['content:publish'] }, (ctx) => ctx.content.delete('posts', 'x'))).toMatch(
			/"content:write"/,
		);
		expect(await attempt({}, (ctx) => ctx.media.list())).toMatch(/"media:read"/);
		expect(await attempt({ permissions: ['media:read'] }, (ctx) => ctx.media.list())).toBe('ok');
	});

	it('call only their hosts, without following redirects', async () => {
		const real = globalThis.fetch;
		const calls: { url: string; redirect?: string }[] = [];
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			calls.push({ url: String(url), redirect: init.redirect });
			return new Response(null, { status: 204 });
		}) as typeof fetch;
		try {
			const network: Partial<Module> = { permissions: ['network'], allowedHosts: ['api.example.com', '*.example.org'] };
			const call = (url: string) => attempt(network, (ctx) => ctx.fetch(url, { redirect: 'follow' }));
			expect(await attempt({}, (ctx) => ctx.fetch('https://api.example.com'))).toMatch(/"network"/);
			expect(await call('https://api.example.com/x')).toBe('ok');
			expect(await call('https://a.b.example.org/x')).toBe('ok');
			for (const url of [
				'https://example.com',
				'https://example.org',
				'https://badexample.org',
				'https://api.example.com.evil.test',
			]) {
				expect(await call(url), url).toMatch(/may not call host/);
			}
			expect(calls).toEqual([
				{ url: 'https://api.example.com/x', redirect: 'manual' },
				{ url: 'https://a.b.example.org/x', redirect: 'manual' },
			]);
		} finally {
			globalThis.fetch = real;
		}
	});

	it('run their hooks for their collections, with their permissions', async () => {
		const seen: string[] = [];
		await start(
			{},
			[],
			[
				{
					name: 'search',
					label: 'Search',
					collections: ['posts'],
					hooks: { afterChange: [({ collection }) => void seen.push(collection)] },
				},
			],
		);
		await post('x');
		await send('PATCH', '/api/settings', { siteName: 'Site' });
		expect(seen).toEqual(['posts']);
		expect(await json('/api/modules')).toEqual([
			{
				name: 'search',
				label: 'Search',
				description: null,
				permissions: [],
				allowedHosts: [],
				hooks: [
					{
						name: 'search.afterChange[0]',
						kind: 'afterChange',
						collections: ['posts'],
						priority: 100,
						timeout: 5000,
						onError: 'abort',
					},
				],
				endpoints: [],
			},
		]);
		expect((await send('GET', '/api/modules', undefined, '')).status).toBe(401);
	});

	it('are listed after the config’s own code', async () => {
		await start({}, [{ method: 'GET', path: '/stats', access: 'public', handler: () => 1 }]);
		expect(await json('/api/modules')).toEqual([
			expect.objectContaining({
				name: null,
				permissions: null,
				endpoints: [{ method: 'GET', path: '/api/stats', access: 'public' }],
			}),
		]);
	});
});
