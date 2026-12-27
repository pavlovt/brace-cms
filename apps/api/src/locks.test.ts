import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	roles: { reader: { collections: { posts: ['read'] } } },
	collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
});

let app: Awaited<ReturnType<typeof createApp>>;
const send = async (method: string, path: string, body?: unknown, token = '', headers: Record<string, string> = {}) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	return { status: res.status, etag: res.headers.get('etag'), body: (text ? JSON.parse(text) : null) as any };
};
const setup = async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	return (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
		.token as string;
};

afterEach(() => vi.useRealTimers());

describe('If-Match', () => {
	it('refuses a write over a newer draft, and passes without the header', async () => {
		const admin = await setup();
		const id = (await send('POST', '/api/posts', { title: 'a' }, admin)).body.id;
		const path = `/api/posts/${id}`;
		const first = (await send('GET', `${path}?draft=1`, undefined, admin)).etag!;
		expect(first).toMatch(/^".+"$/);
		await new Promise((r) => setTimeout(r, 5));
		const second = (await send('PATCH', path, { title: 'b' }, admin, { 'if-match': first })).etag!;
		expect(second).not.toBe(first);
		const old = { 'if-match': first };
		for (const [method, url, body] of [
			['PATCH', path, { title: 'c' }],
			['POST', `${path}/publish`],
			['DELETE', path],
		] as const) {
			const result = await send(method, url, body, admin, old);
			expect([method, url, result.status, result.body.error]).toEqual([method, url, 412, 'stale']);
		}
		expect((await send('GET', `${path}?draft=1`, undefined, admin)).body.title).toBe('b');
		expect((await send('POST', `${path}/publish`, undefined, admin, { 'if-match': second })).status).toBe(200);
		expect((await send('PATCH', path, { title: 'd' }, admin)).status).toBe(200);
	});

	it('refuses to unpublish or restore a version on a stale tag', async () => {
		const admin = await setup();
		const id = (await send('POST', '/api/posts?publish=1', { title: 'a' }, admin)).body.id;
		const path = `/api/posts/${id}`;
		const first = (await send('GET', `${path}?draft=1`, undefined, admin)).etag!;
		await new Promise((r) => setTimeout(r, 5));
		const second = (await send('PATCH', path, { title: 'b' }, admin)).etag!;
		const versions = (await send('GET', `${path}/versions`, undefined, admin)).body as { id: number }[];
		const restore = `${path}/versions/${versions.at(-1)!.id}/restore`;
		const old = { 'if-match': first };
		for (const url of [`${path}/unpublish`, restore]) {
			const result = await send('POST', url, undefined, admin, old);
			expect([url, result.status, result.body.error]).toEqual([url, 412, 'stale']);
		}
		expect((await send('GET', `${path}?draft=1`, undefined, admin)).body.title).toBe('b');
		expect((await send('POST', `${path}/unpublish`, undefined, admin, { 'if-match': second })).status).toBe(200);
	});
});

describe('locks', () => {
	it('is held by one until it lapses, is let go or is taken over', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const admin = await setup();
		const join = async (email: string, role: string) => {
			const invite = (await send('POST', '/api/users/invites', { email, role }, admin)).body;
			const code = invite.token ?? invite.url.split('/').at(-1);
			return (await send('POST', `/api/auth/invite/${code}`, { password: 'correct horse' })).body.token as string;
		};
		const editor = await join('e@example.com', 'editor');
		const reader = await join('r@example.com', 'reader');
		const id = (await send('POST', '/api/posts', { title: 'a' }, admin)).body.id;
		const lock = `/api/posts/${id}/lock`;

		expect((await send('POST', lock, undefined, reader)).status).toBe(403);
		expect((await send('POST', lock, undefined, admin)).status).toBe(200);
		expect((await send('POST', lock, undefined, admin)).status).toBe(200);
		const refused = await send('POST', lock, undefined, editor);
		expect([refused.status, refused.body.lockedBy.email]).toEqual([409, 'admin@example.com']);
		// the lock doesn't stop writes
		expect((await send('PATCH', `/api/posts/${id}`, { title: 'b' }, editor)).status).toBe(200);

		vi.advanceTimersByTime(3 * 60_000);
		expect((await send('GET', lock, undefined, editor)).body.lockedBy).toBeNull();
		expect((await send('POST', lock, undefined, editor)).status).toBe(200);
		expect((await send('POST', `${lock}?takeover=1`, undefined, admin)).body.lockedBy.email).toBe('admin@example.com');
		await send('DELETE', lock, undefined, editor);
		expect((await send('GET', lock, undefined, editor)).body.lockedBy).not.toBeNull();
		await send('DELETE', lock, undefined, admin);
		expect((await send('GET', lock, undefined, editor)).body.lockedBy).toBeNull();
		// none of that is in the audit log
		expect(JSON.stringify((await send('GET', '/api/audit', undefined, admin)).body)).not.toContain('/lock');
	});
});
