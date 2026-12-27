// Purging the CDN when a change alters what a reader without a token sees (cache.purge in the config).
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Config, defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createReferences } from './references.ts';

const fields = [
	{ name: 'title', type: 'text' as const, required: true },
	{ name: 'slug', type: 'slug' as const, from: 'title' },
];
const collections = [
	{ slug: 'authors', access: { read: 'public' as const }, cache: { maxAge: 60 }, fields },
	{
		slug: 'posts',
		access: { read: 'public' as const },
		cache: { maxAge: 60 },
		path: (doc: Record<string, unknown>) => `/blog/${doc.slug}`,
		fields: [...fields, { name: 'author', type: 'relation' as const, to: 'authors' }],
	},
	{
		slug: 'features',
		access: { read: 'public' as const },
		fields: [...fields, { name: 'post', type: 'relation' as const, to: 'posts' }],
	},
	{ slug: 'settings', single: true, access: { read: 'public' as const }, fields },
];
const purge = { provider: 'url' as const, url: 'http://localhost:9/purge' };
const config = defineConfig({ collections, cache: { purge } });

let app: Awaited<ReturnType<typeof createApp>>;
let db: DatabaseSync;
let token: string;
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});

/** The CDN: answers every purge, or fails them all. */
const calls: string[] = [];
const cdn = (ok = true) =>
	(async (url: string) => {
		calls.push(url);
		if (!ok) throw new Error('the CDN is down');
		return new Response(null);
	}) as unknown as typeof fetch;

async function start(cfg: Config = config, fetchFn = cdn()) {
	db = openDb(':memory:');
	app = await createApp({ config: cfg, db, webhookFetch: fetchFn });
	apps.push(app);
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
}

const send = async (method: string, path: string, body?: unknown) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
};
const make = async (slug: string, data: object, publish = true) => {
	const res = await send('POST', `/api/${slug}${publish ? '?publish=1' : ''}`, data);
	expect(res.status).toBe(201);
	return res.body.id as string;
};

/** The tags of each purge queued so far, oldest first. */
const purges = () =>
	(
		db.prepare("SELECT payload FROM webhook_deliveries WHERE event = 'cache.purge' ORDER BY id").all() as {
			payload: string;
		}[]
	).map((row) => (JSON.parse(row.payload).tags as string[]).sort());
/** The tags purged by what `act` does. */
const purgedBy = async (act: () => Promise<unknown>) => {
	const before = purges().length;
	await act();
	return purges().slice(before);
};

describe('purging on change', () => {
	it('purges the entry and its lists on a publish, a live change, an unpublish and a delete', async () => {
		await start();
		let id = '';
		expect(
			await purgedBy(async () => {
				id = await make('authors', { title: 'Ann' });
			}),
		).toEqual([[`entry:authors:${id}`, 'list:authors']]);
		const tags = [[`entry:authors:${id}`, 'list:authors']];
		expect(await purgedBy(() => send('PATCH', `/api/authors/${id}?publish=1`, { title: 'Anna' }))).toEqual(tags);
		expect(await purgedBy(() => send('POST', `/api/authors/${id}/publish`))).toEqual(tags);
		expect(await purgedBy(() => send('POST', `/api/authors/${id}/unpublish`))).toEqual(tags);
		// no longer live: neither unpublishing again nor deleting changes what a reader sees
		expect(await purgedBy(() => send('POST', `/api/authors/${id}/unpublish`))).toEqual([]);
		expect(await purgedBy(() => send('DELETE', `/api/authors/${id}`))).toEqual([]);

		const live = await make('authors', { title: 'Bob' });
		expect(await purgedBy(() => send('DELETE', `/api/authors/${live}`))).toEqual([
			[`entry:authors:${live}`, 'list:authors'],
		]);
	});

	it('purges nothing for a draft: a save, an autosave, a stage, a version restore, a new entry', async () => {
		await start();
		const id = await make('authors', { title: 'Ann' });
		const draft = await make('authors', { title: 'Draft' }, false);
		const purged = await purgedBy(async () => {
			expect((await send('PATCH', `/api/authors/${id}`, { title: 'Only the draft' })).status).toBe(200);
			expect((await send('PATCH', `/api/authors/${id}?autosave=1`, { title: 'Typing' })).status).toBe(200);
			expect((await send('PATCH', `/api/authors/${draft}`, { title: 'Still a draft' })).status).toBe(200);
			const versions = (await send('GET', `/api/authors/${id}/versions`)).body as { id: number }[];
			const restored = await send('POST', `/api/authors/${id}/versions/${versions.at(-1)!.id}/restore`);
			expect(restored.status).toBe(200);
			await make('authors', { title: 'New' }, false);
		});
		expect(purged).toEqual([]);
	});

	it('purges the redirects with an entry that has a path, and when a redirect is added or removed', async () => {
		await start();
		const id = await make('posts', { title: 'One' });
		expect(await purgedBy(() => send('PATCH', `/api/posts/${id}?publish=1`, { slug: 'two' }))).toEqual([
			[`entry:posts:${id}`, 'list:posts', 'redirects'],
		]);
		let made = { status: 0, body: { id: '' } };
		expect(
			await purgedBy(async () => {
				made = await send('POST', '/api/redirects', { from: '/old', to: '/new' });
			}),
		).toEqual([['redirects']]);
		expect(made.status).toBe(201);
		// refused: nothing changed
		expect(await purgedBy(() => send('POST', '/api/redirects', { from: 'no' }))).toEqual([]);
		expect(await purgedBy(() => send('DELETE', `/api/redirects/${made.body.id}`))).toEqual([['redirects']]);
		expect(await purgedBy(() => send('DELETE', `/api/redirects/${made.body.id}`))).toEqual([]);
	});

	it('purges the published entries that point to the changed one, three levels deep', async () => {
		await start();
		const author = await make('authors', { title: 'Ann' });
		const post = await make('posts', { title: 'P', author });
		const draftPost = await make('posts', { title: 'Draft', author }, false);
		const feature = await make('features', { title: 'F', post });
		expect(await purgedBy(() => send('POST', `/api/authors/${author}/publish`))).toEqual([
			[
				`entry:authors:${author}`,
				`entry:features:${feature}`,
				`entry:posts:${post}`,
				'list:authors',
				// the collections of the embedders too, for responses whose tag header was shortened
				'collection:posts',
				'list:posts',
				'collection:features',
				'list:features',
			].sort(),
		]);
		expect(draftPost).toBeTruthy();
	});

	it('purges the lists of the embedding collections, for a response whose tag header was shortened', async () => {
		await start();
		const first = await make('authors', { title: 'Ann' });
		await make('posts', { title: 'P0', author: first });
		for (let i = 1; i < 100; i++)
			await make('posts', { title: `P${i}`, author: await make('authors', { title: `A${i}` }) });
		const list = await app.request('/api/posts?limit=100&depth=1');
		expect(list.status).toBe(200);
		const tags = (list.headers.get('cache-tag') ?? '').split(',');
		// over 8000 bytes: the entry tags are left out, and the collection of the list is all that is left to purge by
		expect(tags).not.toContain(`entry:authors:${first}`);
		expect(tags).toEqual(expect.arrayContaining(['collection:posts', 'list:posts', 'brace']));
		const purged = await purgedBy(() => send('PATCH', `/api/authors/${first}?publish=1`, { title: 'Anna' }));
		expect(purged[0]).toEqual(expect.arrayContaining(['list:posts', 'collection:posts']));
		for (const tag of purged[0]) if (tag.startsWith('entry:')) expect(tags).not.toContain(tag);
	});

	it('purges the collections of the entries that point to it instead, past the cap', async () => {
		await start();
		const author = await make('authors', { title: 'Ann' });
		const post = await make('posts', { title: 'P', author });
		await make('features', { title: 'F', post });
		const references = createReferences(db, config);
		expect(references.embedders([{ collection: 'authors', id: author }], { cap: 1 })).toEqual({
			collections: ['posts', 'features'],
		});
		expect(references.embedders([{ collection: 'authors', id: author }], { levels: 1 })).toEqual({
			entries: [{ collection: 'posts', id: post }],
		});
	});

	it('purges once for a bulk change of several entries', async () => {
		await start();
		const a = await make('authors', { title: 'A' }, false);
		const b = await make('authors', { title: 'B' }, false);
		const purged = await purgedBy(async () => {
			const res = await send('POST', '/api/authors/bulk', { ids: [a, b], action: 'publish' });
			expect(res.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
		});
		expect(purged).toEqual([[`entry:authors:${a}`, `entry:authors:${b}`, 'list:authors'].sort()]);
		// a bulk change of drafts purges nothing
		expect(await purgedBy(() => send('POST', '/api/authors/bulk', { ids: [a, b], action: 'set', data: {} }))).toEqual(
			[],
		);
		expect(
			await purgedBy(() => send('POST', '/api/authors/bulk', { ids: [a, b], action: 'set', data: { title: 'C' } })),
		).toEqual([]);
	});

	it('purges once for a release', async () => {
		await start();
		const a = await make('authors', { title: 'A' }, false);
		const b = await make('authors', { title: 'B' });
		const release = (await send('POST', '/api/releases', { name: 'Launch' })).body.id;
		await send('POST', `/api/releases/${release}/items`, { collection: 'authors', id: a, action: 'publish' });
		await send('POST', `/api/releases/${release}/items`, { collection: 'authors', id: b, action: 'unpublish' });
		const purged = await purgedBy(async () => {
			expect((await send('POST', `/api/releases/${release}/publish`)).status).toBe(200);
		});
		expect(purged).toEqual([[`entry:authors:${a}`, `entry:authors:${b}`, 'list:authors'].sort()]);
	});

	it('purges on a scheduled publish', async () => {
		await start();
		const id = await make('authors', { title: 'Later' }, false);
		const at = new Date(Date.now() + 150).toISOString();
		expect(await purgedBy(() => send('POST', `/api/authors/${id}/schedule`, { action: 'publish', at }))).toEqual([]);
		await vi.waitFor(() => expect(purges()).toEqual([[`entry:authors:${id}`, 'list:authors']]), { timeout: 5000 });
	});

	it('purges a singleton by its id, and nothing for a trash restore, which brings back a draft', async () => {
		await start();
		expect((await send('PATCH', '/api/settings', { title: 'Site' })).status).toBe(201);
		expect(await purgedBy(() => send('POST', '/api/settings/publish'))).toEqual([
			['entry:settings:settings', 'list:settings'],
		]);

		const id = await make('authors', { title: 'Gone' });
		await send('DELETE', `/api/authors/${id}`);
		expect(await purgedBy(() => send('POST', `/api/trash/authors/${id}/restore`))).toEqual([]);
		expect((await send('GET', `/api/authors/${id}?draft=1`)).body.status).toBe('draft');
	});

	it('purges the list when a published entry moves', async () => {
		const ordered = defineConfig({
			collections: [{ slug: 'links', orderable: true, access: { read: 'public' }, fields }],
			cache: { purge },
		});
		await start(ordered);
		const a = await make('links', { title: 'A' });
		const b = await make('links', { title: 'B' });
		const draft = await make('links', { title: 'C' }, false);
		expect(await purgedBy(() => send('POST', `/api/links/${b}/move`, { before: a }))).toEqual([['list:links']]);
		expect(await purgedBy(() => send('POST', `/api/links/${draft}/move`, { before: a }))).toEqual([]);
	});

	it('keeps the save when the CDN fails, or when the purge cannot even be queued', async () => {
		await start(config, cdn(false));
		const id = await make('authors', { title: 'Ann' });
		await vi.waitFor(() =>
			expect(db.prepare("SELECT attempts FROM webhook_deliveries WHERE event = 'cache.purge'").get()).toEqual({
				attempts: 1,
			}),
		);
		expect((await send('GET', `/api/authors/${id}`)).status).toBe(200);

		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		db.exec(`CREATE TEMP TRIGGER no_purges BEFORE INSERT ON main.webhook_deliveries WHEN new.event = 'cache.purge'
			BEGIN SELECT RAISE(ABORT, 'the queue is full'); END`);
		const res = await send('PATCH', `/api/authors/${id}?publish=1`, { title: 'Anna' });
		expect(res.status).toBe(200);
		expect(error).toHaveBeenCalledWith('brace-cms: a cache purge could not be queued:', expect.any(Error));
		error.mockRestore();
		expect((await send('GET', `/api/authors/${id}`)).body.title).toBe('Anna');
	});

	it('queues nothing without cache.purge', async () => {
		await start(defineConfig({ collections }));
		const id = await make('authors', { title: 'Ann' });
		await send('POST', `/api/authors/${id}/unpublish`);
		await send('POST', '/api/redirects', { from: '/old', to: '/new' });
		expect(purges()).toEqual([]);
		expect(db.prepare("SELECT * FROM settings WHERE key = 'cache_purge_layout'").get()).toBeUndefined();
	});
});

describe('purging everything after the locales or the sites change', () => {
	const boot = async (localization: Config['localization'], sites?: Config['sites']) => {
		const one = await createApp({ config: defineConfig({ collections, localization, sites, cache: { purge } }), db });
		apps.push(one);
		one.close();
	};

	it('purges brace at the first start with other locales or sites, and not before', async () => {
		db = openDb(':memory:');
		await boot({ locales: ['en'] });
		// the first start has nothing to compare with
		expect(purges()).toEqual([]);
		await boot({ locales: ['en'] });
		expect(purges()).toEqual([]);
		await boot({ locales: ['en', 'bg'] });
		expect(purges()).toEqual([['brace']]);
		await boot({ locales: ['en', 'bg'] });
		expect(purges()).toEqual([['brace']]);
		await boot({ locales: ['en', 'bg'] }, [{ name: 'main' }, { name: 'shop' }]);
		expect(purges()).toEqual([['brace'], ['brace']]);
	});
});
