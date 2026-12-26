// What the API needs of Hino, tried on a small controller: a typed context, a guard, a value that is
// provided, and the API's own shape for the errors Hino answers.
import type { Context } from 'hono';
import {
	Controller,
	createApp,
	createToken,
	Get,
	inject,
	type ExecutionContext,
	type GuardFunction,
	UseGuards,
} from 'hinojs';
import { defineConfig } from '@brace-cms/schema';
import { expect, test } from 'vitest';
import { createApp as createCms } from './app.ts';
import { openDb } from './db.ts';

type Env = { Variables: { who: string } };
const GREETING = createToken<string>('greeting');

const signedIn: GuardFunction = (context: ExecutionContext) => {
	const who = context.c.req.header('x-who');
	if (who) context.c.set('who', who);
	return Boolean(who);
};

@Controller('hello')
class HelloController {
	private greeting = inject(GREETING);

	@Get()
	@UseGuards(signedIn)
	hello(_input: unknown, c: Context<Env>) {
		return { message: `${this.greeting}, ${c.get('who')}` };
	}
}

test("a controller with a typed context, a guard and the API's shape of errors", async () => {
	const app = await createApp({
		controllers: [HelloController],
		providers: [{ provide: GREETING, useValue: 'Hello' }],
		logger: false,
		requireGuards: true,
		renderProblem: (problem, c) =>
			c.json({ error: problem.status === 404 ? 'not_found' : 'forbidden' }, problem.status as 403),
	});
	const ok = await app.request('/hello', { headers: { 'x-who': 'Ada' } });
	expect(await ok.json()).toEqual({ message: 'Hello, Ada' });
	const refused = await app.request('/hello');
	expect(refused.status).toBe(403);
	expect(await refused.json()).toEqual({ error: 'forbidden' });
	expect(await (await app.request('/nowhere')).json()).toEqual({ error: 'not_found' });
});

test("a body may be larger than Hino's own limit: the routes that need a limit have theirs", async () => {
	const app = await createCms({
		config: defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'body', type: 'textarea' }] }] }),
		db: openDb(':memory:'),
	});
	const post = (path: string, body: unknown, token = '') =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
			body: JSON.stringify(body),
		});
	const setup = await post('/api/auth/setup', { email: 'a@example.test', password: 'password123' });
	const { token } = (await setup.json()) as { token: string };
	const body = 'long '.repeat(300_000);
	const saved = await post('/api/posts', { body }, token);
	expect(saved.status).toBe(201);
	expect(((await saved.json()) as { body: string }).body.length).toBe(body.length);
});
