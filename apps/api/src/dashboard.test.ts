import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	sites: [{ name: 'one' }, { name: 'two' }],
	collections: [
		{
			slug: 'posts',
			workflow: { stages: [{ name: 'draft' }, { name: 'review' }, { name: 'ready' }] },
			fields: [{ name: 'title', type: 'text' }],
		},
		{
			slug: 'secrets',
			access: { read: ({ user }) => user?.role === 'admin' },
			fields: [{ name: 'title', type: 'text' }],
		},
	],
});

describe('the dashboard', () => {
	it('shows what the role may see of the site', async () => {
		const app = await createApp({ config, db: openDb(':memory:') });
		const send = async (method: string, path: string, body?: unknown, token = '') => {
			const res = await app.request(path, {
				method,
				headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			return { status: res.status, body: (await res.json()) as any };
		};
		const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
			.body.token;
		const invite = (await send('POST', '/api/users/invites', { email: 'a@example.com', role: 'author' }, admin)).body;
		const code = invite.token ?? invite.url.split('/').at(-1);
		const author = (await send('POST', `/api/auth/invite/${code}`, { password: 'correct horse' })).body.token;

		const plain = (await send('POST', '/api/posts', { title: 'Plain' }, admin)).body.id;
		const reviewed = (await send('POST', '/api/posts', { title: 'Reviewed' }, admin)).body.id;
		await send('POST', `/api/posts/${reviewed}/stage`, { stage: 'review' }, admin);
		await send('POST', '/api/posts?site=two', { title: 'Elsewhere' }, admin);
		await send('POST', '/api/secrets', { title: 'Hidden' }, admin);
		// scheduling takes the publish stage
		await send('POST', `/api/posts/${plain}/stage`, { stage: 'ready' }, admin);
		expect(
			(await send('POST', `/api/posts/${plain}/schedule`, { action: 'publish', at: '2099-01-01T00:00:00Z' }, admin))
				.status,
		).toBeLessThan(300);

		expect((await send('GET', '/api/dashboard')).status).toBe(401);
		const mine = (await send('GET', '/api/dashboard', undefined, admin)).body;
		expect(mine.recent.map((e: any) => e.title).sort()).toEqual(['Hidden', 'Plain', 'Reviewed']);
		expect(mine.recent.find((e: any) => e.title === 'Plain').author).toBe('admin@example.com');
		expect(mine.review.map((e: any) => e.title).sort()).toEqual(['Plain', 'Reviewed']);
		expect(mine.scheduled).toMatchObject([{ title: 'Plain', action: 'publish' }]);

		const theirs = (await send('GET', '/api/dashboard', undefined, author)).body;
		expect(theirs.recent.map((e: any) => e.title).sort()).toEqual(['Plain', 'Reviewed']);
		// authors publish only their own
		expect(theirs.scheduled).toEqual([]);
	});
});
