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

	it('shows the ten newest entries of all collections, and the next ten scheduled, and looks up no more', async () => {
		const db = openDb(':memory:');
		const app = await createApp({ config, db });
		const setup = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
		});
		const { token } = (await setup.json()) as { token: string };
		const day = (i: number) => new Date(Date.UTC(2090, 0, 1 + i)).toISOString();
		const entry = db.prepare(
			'INSERT INTO entries (id, collection, data, created_at, updated_at, site) VALUES (?, ?, ?, ?, ?, ?)',
		);
		const schedule = db.prepare(
			"INSERT INTO schedules (collection, entry_id, action, at, created_at) VALUES (?, ?, 'publish', ?, '2026')",
		);
		for (let i = 0; i < 30; i++) {
			const slug = i % 2 ? 'posts' : 'secrets';
			entry.run(`e${i}`, slug, JSON.stringify({ title: `Entry ${i}` }), day(i), day(i), i % 3 ? 'one' : 'two');
			schedule.run(slug, `e${i}`, day(60 - i));
		}
		db.prepare(
			"INSERT INTO releases (id, name, status, scheduled_at, created_at) VALUES ('r', 'Spring', 'open', ?, '2026')",
		).run(day(33));
		const titles = (list: { title: string }[]) => list.map((one) => one.title);
		const res = await app.request('/api/dashboard', { headers: { authorization: `Bearer ${token}` } });
		const shown = (await res.json()) as { recent: { title: string }[]; scheduled: { title: string }[] };
		const mine = Array.from({ length: 30 }, (_, i) => 29 - i).filter((i) => i % 3);
		expect(titles(shown.recent)).toEqual(mine.slice(0, 10).map((i) => `Entry ${i}`));
		// in the order of their time, with the release among them
		expect(titles(shown.scheduled)).toEqual([
			'Entry 29',
			'Entry 28',
			'Spring',
			...mine.slice(2, 9).map((i) => `Entry ${i}`),
		]);
	});
});
