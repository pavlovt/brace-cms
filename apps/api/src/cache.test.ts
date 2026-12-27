import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CachePurge } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { createPurger, purgeRequests, purgeSender, tagHeaders } from './cache.ts';
import { openDb } from './db.ts';
import { createWebhooks } from './webhooks.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'authors',
			access: { read: 'public' },
			cache: { maxAge: 60 },
			fields: [{ name: 'name', type: 'text', required: true }],
		},
		{
			slug: 'posts',
			access: { read: 'public' },
			cache: { maxAge: 60 },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
		{ slug: 'pages', access: { read: 'public' }, fields: [{ name: 'title', type: 'text', required: true }] },
	],
});

async function setup() {
	const app = await createApp({ config, db: openDb(':memory:') });
	const res = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await res.json()) as { token: string };
	const as = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
	const made = async (slug: string, body: unknown) =>
		(
			(await (
				await app.request(`/api/${slug}?publish=1`, { method: 'POST', headers: as, body: JSON.stringify(body) })
			).json()) as { id: string }
		).id;
	const author = await made('authors', { name: 'Ann' });
	const post = await made('posts', { title: 'Hello', author });
	const page = await made('pages', { title: 'About' });
	return { app, as, author, post, page };
}

const tagsOf = (res: Response) => (res.headers.get('cache-tag') ?? '').split(',').filter(Boolean);

describe('cache tags on public cached reads', () => {
	it('puts the collection, the list and every entry in the body on an anonymous list', async () => {
		const { app, post } = await setup();
		const res = await app.request('/api/posts');
		expect(res.headers.get('cache-control')).toBe('public, max-age=60');
		expect(tagsOf(res)).toEqual(['collection:posts', `entry:posts:${post}`, 'list:posts', 'brace']);
		// the same tags for a CDN that reads Surrogate-Key, separated by spaces
		expect(res.headers.get('surrogate-key')).toBe(tagsOf(res).join(' '));
	});

	it('puts the entry, but no list, on one entry', async () => {
		const { app, post } = await setup();
		expect(tagsOf(await app.request(`/api/posts/${post}`))).toEqual([
			'collection:posts',
			`entry:posts:${post}`,
			'brace',
		]);
	});

	it('adds the entry a relation filled in by depth, and nothing for a relation left as an id', async () => {
		const { app, post, author } = await setup();
		expect(tagsOf(await app.request(`/api/posts/${post}?depth=1`))).toContain(`entry:authors:${author}`);
		expect(tagsOf(await app.request(`/api/posts?depth=1`))).toContain(`entry:authors:${author}`);
		expect(tagsOf(await app.request(`/api/posts/${post}`))).not.toContain(`entry:authors:${author}`);
	});

	it('sends no tags when the response is not public and cached', async () => {
		const { app, as, post, page } = await setup();
		const none = (res: Response) => {
			expect(res.headers.get('cache-tag')).toBeNull();
			expect(res.headers.get('surrogate-key')).toBeNull();
		};
		// a key or a user, a draft, and a collection that doesn't ask for a cache
		none(await app.request('/api/posts', { headers: as }));
		none(await app.request(`/api/posts/${post}?draft=1`, { headers: as }));
		none(await app.request(`/api/posts/${post}?depth=1`, { headers: { authorization: as.authorization } }));
		none(await app.request('/api/pages'));
		none(await app.request(`/api/pages/${page}`));
	});

	it('sends no tags with an API key either', async () => {
		const { app, as } = await setup();
		const key = (
			(await (
				await app.request('/api/keys', {
					method: 'POST',
					headers: as,
					body: JSON.stringify({ name: 'reader', access: 'read' }),
				})
			).json()) as {
				key: string;
			}
		).key;
		const res = await app.request('/api/posts', { headers: { authorization: `Bearer ${key}` } });
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-tag')).toBeNull();
		expect(res.headers.get('surrogate-key')).toBeNull();
	});

	it('tags the redirects of an anonymous reader, and keeps their cache-control as it was', async () => {
		const { app, as } = await setup();
		const anonymous = await app.request('/api/redirects');
		expect(anonymous.headers.get('cache-tag')).toBe('redirects,brace');
		expect(anonymous.headers.get('surrogate-key')).toBe('redirects brace');
		expect(anonymous.headers.get('cache-control')).toBeNull();
		expect((await app.request('/api/redirects', { headers: as })).headers.get('cache-tag')).toBeNull();
	});

	it('leaves no tag for an id or a slug that is a property of Object', async () => {
		const { app } = await setup();
		for (const path of [
			'/api/posts/constructor',
			'/api/posts/__proto__',
			'/api/constructor',
			'/api/__proto__',
			'/api/__proto__/constructor',
		]) {
			const res = await app.request(path);
			expect(res.status, path).toBe(404);
			expect(res.headers.get('cache-tag'), path).toBeNull();
		}
		// and `sort` or `select` with such a name is refused, not tagged
		const sorted = await app.request('/api/posts?sort=constructor&select=__proto__');
		expect(sorted.status).toBe(400);
		expect(sorted.headers.get('cache-tag')).toBeNull();
	});
});

describe('tagHeaders', () => {
	it('always adds brace, last', () => {
		expect(tagHeaders(new Set())).toEqual({ 'cache-tag': 'brace', 'surrogate-key': 'brace' });
		expect(tagHeaders(new Set(['brace', 'collection:a']))['cache-tag']).toBe('collection:a,brace');
	});

	it('drops a tag that is not a safe header token', () => {
		const tags = new Set([
			'ok:1',
			'two words',
			'a,b',
			'x\r\nset-cookie: a=b',
			'',
			'é',
			'a'.repeat(201),
			'entry:posts:__proto__',
		]);
		expect(tagHeaders(tags)['cache-tag']).toBe('ok:1,entry:posts:__proto__,brace');
	});

	it('keeps to 8000 bytes by leaving out the entry tags', () => {
		const tags = new Set(['collection:posts', 'list:posts']);
		for (let i = 0; i < 1000; i++) tags.add(`entry:posts:${String(i).padStart(26, '0')}`);
		const { 'cache-tag': tag, 'surrogate-key': key } = tagHeaders(tags);
		expect(tag).toBe('collection:posts,list:posts,brace');
		expect(key).toBe('collection:posts list:posts brace');
		// under the cap everything stays
		const few = new Set(['collection:posts', ...[...tags].filter((t) => t.startsWith('entry:')).slice(0, 10)]);
		expect(tagHeaders(few)['cache-tag'].split(',')).toHaveLength(12);
		expect(Buffer.byteLength(tagHeaders(few)['cache-tag'])).toBeLessThanOrEqual(8000);
	});
});

const token = 'secret-token-0123456789';
const manyTags = (n: number) => Array.from({ length: n }, (_, i) => `entry:posts:${i}`);

describe('purgeRequests', () => {
	it('asks Cloudflare by tag, 30 tags at a time, with the token from the environment', () => {
		const purge: CachePurge = { provider: 'cloudflare', zoneId: 'zone123' };
		const requests = purgeRequests(purge, manyTags(31), { CLOUDFLARE_API_TOKEN: token });
		expect(requests).toHaveLength(2);
		expect(requests[0]).toEqual({
			url: 'https://api.cloudflare.com/client/v4/zones/zone123/purge_cache',
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ tags: manyTags(30) }),
		});
		expect(JSON.parse(requests[1].body!)).toEqual({ tags: ['entry:posts:30'] });
		// a variable of its own
		const own = purgeRequests({ ...purge, tokenEnv: 'CF_PURGE' }, ['brace'], { CF_PURGE: 'other' });
		expect(own[0].headers.authorization).toBe('Bearer other');
	});

	it('asks Fastly by surrogate key, 256 keys at a time', () => {
		const purge: CachePurge = { provider: 'fastly', serviceId: 'svc1' };
		const requests = purgeRequests(purge, manyTags(257), { FASTLY_API_TOKEN: token });
		expect(requests).toHaveLength(2);
		expect(requests[0].url).toBe('https://api.fastly.com/service/svc1/purge');
		expect(requests[0].method).toBe('POST');
		expect(requests[0].headers).toEqual({
			'fastly-key': token,
			'content-type': 'application/json',
			accept: 'application/json',
		});
		expect(JSON.parse(requests[0].body!)).toEqual({ surrogate_keys: manyTags(256) });
		expect(JSON.parse(requests[1].body!)).toEqual({ surrogate_keys: ['entry:posts:256'] });
	});

	it('calls an address of your own, with the tags in a body template and variables in the headers', () => {
		const purge: CachePurge = {
			provider: 'url',
			url: 'https://purge.example.com/hook',
			method: 'purge',
			headers: { 'x-token': 'Token {env:PURGE_TOKEN}', 'content-type': 'text/plain' },
			body: 'keys={tags} json={tagsJson} $&',
			tagsPerRequest: 2,
		};
		const requests = purgeRequests(purge, ['a', 'b', 'c'], { PURGE_TOKEN: token });
		expect(requests).toEqual([
			{
				url: 'https://purge.example.com/hook',
				method: 'PURGE',
				headers: { 'x-token': `Token ${token}`, 'content-type': 'text/plain' },
				body: 'keys=a,b json=["a","b"] $&',
			},
			{
				url: 'https://purge.example.com/hook',
				method: 'PURGE',
				headers: { 'x-token': `Token ${token}`, 'content-type': 'text/plain' },
				body: 'keys=c json=["c"] $&',
			},
		]);
		// by default a POST of {"tags":[...]}, 100 tags at a time
		const plain = purgeRequests({ provider: 'url', url: 'https://purge.example.com/' }, manyTags(101), {});
		expect(plain).toHaveLength(2);
		expect(plain[0]).toMatchObject({
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ tags: manyTags(100) }),
		});
	});

	it('puts the tags in a header too, space separated, as Varnish xkey reads them', () => {
		const purge: CachePurge = {
			provider: 'url',
			url: 'http://localhost:6081/',
			method: 'PURGE',
			headers: { 'xkey-purge': '{tags}', 'x-token': '{env:PURGE_TOKEN}' },
			body: '',
		};
		const [request] = purgeRequests(purge, ['entry:posts:1', 'list:posts'], { PURGE_TOKEN: '{tags}' });
		// a value put in is not filled in again
		expect(request.headers).toEqual({
			'xkey-purge': 'entry:posts:1 list:posts',
			'x-token': '{tags}',
			'content-type': 'application/json',
		});
	});

	it('names a missing or unusable variable, never a value', () => {
		expect(() => purgeRequests({ provider: 'cloudflare', zoneId: 'z' }, ['a'], {})).toThrow(
			/^The environment variable CLOUDFLARE_API_TOKEN is not set$/,
		);
		expect(() =>
			purgeRequests({ provider: 'fastly', serviceId: 's', tokenEnv: 'MY_KEY' }, ['a'], { MY_KEY: '' }),
		).toThrow(/MY_KEY is not set/);
		const bad = () =>
			purgeRequests({ provider: 'url', url: 'https://a.example.com/', headers: { a: '{env:X}' } }, ['a'], {
				X: `${token}\r\nx: y`,
			});
		expect(bad).toThrow(/^The environment variable X has a character a header can't hold$/);
	});
});

describe('the purge queue', () => {
	const setup = (purge: CachePurge | undefined, env: Record<string, string | undefined>, fetchFn?: typeof fetch) => {
		const db = openDb(':memory:');
		const calls: { url: string; init: RequestInit }[] = [];
		const record = (async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			return new Response(null);
		}) as unknown as typeof fetch;
		const webhooks = createWebhooks(db, { fetchFn: fetchFn ?? record, custom: purgeSender(purge, env) });
		const purgeTags = createPurger({ webhooks, config: { cache: purge && { purge } } });
		const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
		return { db, webhooks, purgeTags, calls, rows };
	};

	it('queues one delivery per request, sends it, and keeps the token out of the database', async () => {
		const { webhooks, purgeTags, calls, rows } = setup(
			{ provider: 'cloudflare', zoneId: 'zone123' },
			{ CLOUDFLARE_API_TOKEN: token },
		);
		const ids = purgeTags([...manyTags(31), 'entry:posts:0', 'two words', 'a,b', 'x\r\ny', '', 'é', 'a'.repeat(201)]);
		expect(ids).toHaveLength(2);
		await webhooks.sendDue();
		expect(calls.map((c) => c.url)).toEqual(
			Array(2).fill('https://api.cloudflare.com/client/v4/zones/zone123/purge_cache'),
		);
		expect(calls[0].init).toMatchObject({
			method: 'POST',
			headers: { authorization: `Bearer ${token}` },
			redirect: 'manual',
		});
		expect(JSON.parse(calls[0].init.body as string)).toEqual({ tags: manyTags(30) });
		expect(JSON.parse(calls[1].init.body as string)).toEqual({ tags: ['entry:posts:30'] });

		const deliveries = rows('webhook_deliveries');
		expect(deliveries.map((d) => [d.id, d.webhook_id, d.event, d.url, d.status])).toEqual([
			[ids[0], 'cache-purge', 'cache.purge', null, 'success'],
			[ids[1], 'cache-purge', 'cache.purge', null, 'success'],
		]);
		expect(JSON.parse(deliveries[1].payload as string)).toEqual({ tags: ['entry:posts:30'] });
		expect(JSON.stringify([deliveries, rows('webhook_attempts')])).not.toContain(token);
		webhooks.stop();
	});

	it('records a missing variable as a failed try, and tries again later', async () => {
		const env: Record<string, string | undefined> = {};
		const { webhooks, purgeTags, calls, rows } = setup({ provider: 'fastly', serviceId: 'svc1' }, env);
		const [id] = purgeTags(['brace'], 'automation-1');
		await webhooks.sendDue();
		expect(calls).toHaveLength(0);
		expect(rows('webhook_attempts').map((a) => [a.delivery_id, a.status_code, a.error])).toEqual([
			[id, null, 'The environment variable FASTLY_API_TOKEN is not set'],
		]);
		const [waiting] = rows('webhook_deliveries');
		expect(waiting).toMatchObject({ webhook_id: 'automation-1', status: 'pending', attempts: 1 });
		const next = Date.parse(waiting.next_attempt_at as string);
		expect(next - Date.now()).toBeGreaterThan(50_000);

		env.FASTLY_API_TOKEN = token; // read when the request is made
		await webhooks.sendDue(new Date(next + 1));
		expect(calls).toHaveLength(1);
		expect(calls[0].init.headers).toMatchObject({ 'fastly-key': token });
		expect(rows('webhook_deliveries')[0]).toMatchObject({ status: 'success', attempts: 2 });
		expect(JSON.stringify(rows('webhook_attempts'))).not.toContain(token);
		webhooks.stop();
	});

	it('keeps the token out of the tries when the call fails', async () => {
		const failing = (async () => {
			throw new Error('connect ECONNREFUSED');
		}) as unknown as typeof fetch;
		const { webhooks, purgeTags, rows } = setup(
			{ provider: 'cloudflare', zoneId: 'z' },
			{ CLOUDFLARE_API_TOKEN: token },
			failing,
		);
		purgeTags(['brace']);
		await webhooks.sendDue();
		expect(rows('webhook_attempts').map((a) => a.error)).toEqual(['connect ECONNREFUSED']);
		expect(JSON.stringify([rows('webhook_deliveries'), rows('webhook_attempts')])).not.toContain(token);
		webhooks.stop();
	});

	it('queues nothing without valid tags or without a purge config', async () => {
		const configured = setup({ provider: 'cloudflare', zoneId: 'z' }, { CLOUDFLARE_API_TOKEN: token });
		expect(configured.purgeTags(['two words', '__proto__ x', ''])).toEqual([]);
		expect(configured.rows('webhook_deliveries')).toHaveLength(0);
		configured.webhooks.stop();

		const none = setup(undefined, {});
		expect(none.purgeTags(['brace'])).toEqual([]);
		expect(none.rows('webhook_deliveries')).toHaveLength(0);
		// a purge left over from a config that had one fails, instead of waiting for ever
		none.webhooks.enqueueCustom('cache-purge', 'cache.purge', { tags: ['brace'] });
		await none.webhooks.sendDue();
		expect(none.rows('webhook_attempts').map((a) => a.error)).toEqual(['No cache purge is configured']);
		expect(none.calls).toHaveLength(0);
		none.webhooks.stop();
	});

	it('leaves other deliveries alone', async () => {
		const { webhooks, calls } = setup({ provider: 'cloudflare', zoneId: 'z' }, { CLOUDFLARE_API_TOKEN: token });
		webhooks.enqueue('https://hooks.example.com/a', { hello: 1 }, 'automation-1');
		await webhooks.sendDue();
		expect(calls.map((c) => c.url)).toEqual(['https://hooks.example.com/a']);
		expect(calls[0].init.headers).not.toHaveProperty('authorization');
		webhooks.stop();
	});

	it("reaches the operator's own address on this machine, which webhooks may not", async () => {
		const got: { method?: string; headers: Record<string, unknown>; body: string }[] = [];
		const server = createServer((req, res) => {
			let body = '';
			req.on('data', (c) => (body += c));
			req.on('end', () => {
				got.push({ method: req.method, headers: req.headers, body });
				res.end();
			});
		});
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
		const { port } = server.address() as AddressInfo;
		const db = openDb(':memory:');
		const purge: CachePurge = {
			provider: 'url',
			url: `http://127.0.0.1:${port}/`,
			method: 'PURGE',
			headers: { 'xkey-purge': '{env:VARNISH_KEY}' },
			body: '{tags}',
		};
		const webhooks = createWebhooks(db, { custom: purgeSender(purge, { VARNISH_KEY: 'k1' }) }); // allowPrivate is off
		createPurger({ webhooks, config: { cache: { purge } } })(['list:posts', 'brace']);
		await webhooks.sendDue();
		server.close();
		expect(got).toEqual([expect.objectContaining({ method: 'PURGE', body: 'list:posts,brace' })]);
		expect(got[0].headers['xkey-purge']).toBe('k1');
		expect(db.prepare('SELECT status FROM webhook_deliveries').get()).toEqual({ status: 'success' });
		webhooks.stop();
	});
});
