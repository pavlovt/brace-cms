import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	roles: { reader: { collections: { posts: ['read'] } } },
	collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }],
});

describe('comments and tasks', () => {
	it('keeps to who may do what, and goes with the entry', async () => {
		const db = openDb(':memory:');
		const app = await createApp({ config, db });
		const send = async (method: string, path: string, body?: unknown, token = '') => {
			const res = await app.request(path, {
				method,
				headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const text = await res.text();
			return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
		};
		const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' }))
			.body.token;
		const join = async (email: string, role: string) => {
			const invite = (await send('POST', '/api/users/invites', { email, role }, admin)).body;
			const code = invite.token ?? invite.url.split('/').at(-1);
			return (await send('POST', `/api/auth/invite/${code}`, { password: 'correct horse' })).body.token as string;
		};
		const reader = await join('r@example.com', 'reader');
		const other = await join('o@example.com', 'reader');
		const entry = (await send('POST', '/api/posts', { title: 'Post' }, admin)).body.id;
		const path = `/api/posts/${entry}/comments`;
		const key = (await send('POST', '/api/keys', { name: 'k', access: 'write' }, admin)).body.key;

		expect((await send('GET', path)).status).toBe(401);
		expect((await send('GET', path, undefined, key)).status).toBe(403);
		expect((await send('POST', path, { body: '  ' }, reader)).body.issues).toHaveProperty('body');
		const people = (await send('GET', path, undefined, reader)).body.people;
		expect(people.map((u: any) => u.email)).toEqual(['admin@example.com', 'o@example.com', 'r@example.com']);
		expect((await send('POST', path, { body: 'x', task: true, assignee: 'nobody' }, reader)).status).toBe(400);

		const mine = (await send('POST', path, { body: 'Check this', task: true, assignee: people[1].id }, reader)).body;
		expect(mine).toMatchObject({
			task: true,
			assignee: { email: 'o@example.com' },
			author: { email: 'r@example.com' },
		});
		// newer tasks on entries that are gone don't push it off the list
		const gone = db.prepare(
			`INSERT INTO comments (id, collection, entry_id, author_id, author_email, body, task, assignee_id, created_at, updated_at)
			 VALUES (?, 'posts', 'gone', 'x', 'x@example.com', 'old', 1, ?, '2999-01-01', '2999-01-01')`,
		);
		for (let i = 0; i < 100; i++) gone.run(`gone${i}`, people[1].id);
		expect((await send('GET', '/api/dashboard', undefined, other)).body.tasks).toMatchObject([
			{ task: 'Check this', title: 'Post' },
		]);
		db.exec("DELETE FROM comments WHERE entry_id = 'gone'");
		expect((await send('GET', '/api/dashboard', undefined, reader)).body.tasks).toEqual([]);

		// the one it is for may close it, but not rewrite or delete it
		expect((await send('PATCH', `${path}/${mine.id}`, { body: 'Other words' }, other)).status).toBe(403);
		expect((await send('DELETE', `${path}/${mine.id}`, undefined, other)).status).toBe(403);
		expect((await send('PATCH', `${path}/${mine.id}`, { done: true }, other)).body.doneBy).toBe('o@example.com');
		expect((await send('GET', '/api/dashboard', undefined, other)).body.tasks).toEqual([]);
		expect((await send('PATCH', `${path}/${mine.id}`, { body: 'Reworded' }, reader)).body.body).toBe('Reworded');

		const theirs = (await send('POST', path, { body: 'Another' }, other)).body;
		expect((await send('DELETE', `${path}/${theirs.id}`, undefined, admin)).status).toBe(204);

		const count = () => (db.prepare('SELECT count(*) AS n FROM comments').get() as { n: number }).n;
		await send('DELETE', `/api/posts/${entry}`, undefined, admin);
		expect(count()).toBe(1);
		expect((await send('DELETE', `/api/trash/posts/${entry}`, undefined, admin)).status).toBeLessThan(300);
		expect(count()).toBe(0);
	});
});
