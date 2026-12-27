import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createRealtime } from './realtime.ts';

const config = defineConfig({
	sites: [{ name: 'main' }, { name: 'other' }],
	collections: [
		{
			slug: 'posts',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text' },
				{ name: 'secret', type: 'text', access: { read: ({ user }) => user !== null } },
			],
		},
		{ slug: 'notes', fields: [{ name: 'title', type: 'text' }] },
		{ slug: 'settings', single: true, access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] },
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const open: ReadableStreamDefaultReader<Uint8Array>[] = [];

const send = (method: string, path: string, body?: unknown, as: string = token) =>
	app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const ok = async (method: string, path: string, body?: unknown) => {
	const res = await send(method, path, body);
	expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
	return (res.status === 204 ? {} : await res.json()) as { id: string };
};

type Event = { event: string; data: { collection: string; id: string; doc: Record<string, unknown> | null } };

/** Opens a stream; the function it gives reads until `count` events have come. */
async function listen(path: string, as: string = token) {
	const res = await send('GET', path, undefined, as);
	expect(res.status).toBe(200);
	expect(res.headers.get('content-type')).toBe('text/event-stream');
	const reader = res.body!.getReader();
	open.push(reader);
	const decoder = new TextDecoder();
	let text = '';
	return async (count: number): Promise<Event[]> => {
		const events = () =>
			text
				.split('\n\n')
				.slice(0, -1)
				.filter((block) => block.startsWith('event: '))
				.map((block) => {
					const line = (name: string) =>
						block
							.split('\n')
							.find((l) => l.startsWith(`${name}: `))!
							.slice(name.length + 2);
					return { event: line('event'), data: JSON.parse(line('data')) };
				});
		while (events().length < count) text += decoder.decode((await reader.read()).value);
		return events();
	};
}

describe('realtime', () => {
	beforeEach(async () => {
		for (const reader of open.splice(0)) await reader.cancel();
		app = await createApp({ config, db: openDb(':memory:') });
		const first = await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }, '');
		token = ((await first.json()) as { token: string }).token;
	});

	it('drops a listener that unsubscribes', () => {
		const realtime = createRealtime();
		const stop = realtime.listen(() => {});
		expect(realtime.size).toBe(1);
		stop();
		expect(realtime.size).toBe(0);
	});

	it('sends visitors what happens to the published copy only', async () => {
		const read = await listen('/api/posts/events', '');
		const { id } = await ok('POST', '/api/posts', { title: 'Draft', secret: 'x' });
		await ok('POST', `/api/posts/${id}/publish`);
		await ok('PATCH', `/api/posts/${id}`, { title: 'Next draft' });
		await ok('POST', `/api/posts/${id}/unpublish`);
		await ok('POST', `/api/posts/${id}/publish`);
		await ok('DELETE', `/api/posts/${id}`);
		const events = await read(4);
		expect(events.map((e) => e.event)).toEqual(['publish', 'unpublish', 'publish', 'delete']);
		expect(events[0].data).toMatchObject({ collection: 'posts', id, doc: { title: 'Draft' } });
		expect(events[0].data.doc).not.toHaveProperty('secret');
		expect(events[3].data.doc).toBeNull();
	});

	it('sends every change to those who read drafts', async () => {
		const read = await listen('/api/posts/events?draft=1');
		const { id } = await ok('POST', '/api/posts', { title: 'One', secret: 'x' });
		await ok('PATCH', `/api/posts/${id}`, { title: 'Two' });
		await ok('POST', `/api/posts/${id}/publish`);
		await ok('DELETE', `/api/posts/${id}`);
		const events = await read(4);
		expect(events.map((e) => e.event)).toEqual(['create', 'update', 'publish', 'delete']);
		expect(events[1].data.doc).toMatchObject({ title: 'Two', secret: 'x' });
	});

	it('can follow one entry, a singleton included', async () => {
		const { id } = await ok('POST', '/api/posts', { title: 'Mine' });
		const one = await listen(`/api/posts/${id}/events?draft=1`);
		const settings = await listen('/api/settings/events?draft=1');
		await ok('POST', '/api/posts', { title: 'Other' });
		await ok('PATCH', '/api/settings', { title: 'Site' });
		await ok('PATCH', `/api/posts/${id}`, { title: 'Changed' });
		expect((await one(1)).map((e) => e.data.id)).toEqual([id]);
		expect((await settings(1))[0].data.doc).toMatchObject({ title: 'Site' });
	});

	it('keeps sites apart', async () => {
		const other = await listen('/api/posts/events?draft=1&site=other');
		await ok('POST', '/api/posts', { title: 'Main' });
		await ok('POST', '/api/posts?site=other', { title: 'Theirs' });
		expect((await other(1))[0].data.doc).toMatchObject({ title: 'Theirs' });
	});

	it('takes the rights to read the collection', async () => {
		expect((await send('GET', '/api/notes/events', undefined, '')).status).toBe(401);
		expect((await send('GET', '/api/posts/events?draft=1', undefined, '')).status).toBe(401);
	});
});
