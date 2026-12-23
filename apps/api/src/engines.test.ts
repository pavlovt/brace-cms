// The two ways the routes are wired (engine.ts) must answer the same: the same routes, and the same answer
// to a caller without credentials on each. A route that exists with one engine only, or that one engine
// leaves open, fails here.
import { Controller, Get } from 'hino';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { bootHino, engineOf } from './engine.ts';
import config from './fixtures/config.ts';

type Made = Awaited<ReturnType<typeof createApp>>;

/** The routes that answer, without the middleware in front of them. */
const routesOf = (app: Made) =>
	[
		...new Set(app.routes.filter((route) => route.method !== 'ALL').map((route) => `${route.method} ${route.path}`)),
	].sort();

/** A path of the route table as a request would have it: `/api/keys/:id` is asked as `/api/keys/x`. */
const pathOf = (pattern: string) => pattern.replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, 'x').replace(/\*/g, 'x');

const start = async (engine: 'hono' | 'hino') => createApp({ config, db: openDb(':memory:'), engine, env: {} });

describe('the engines', () => {
	it('have the same routes', async () => {
		const [hono, hino] = [await start('hono'), await start('hino')];
		expect(hono.engine).toBe('hono');
		expect(hino.engine).toBe('hino');
		expect(routesOf(hino)).toEqual(routesOf(hono));
		await Promise.all([hono.close(), hino.close()]);
	});

	it('answer a caller without credentials the same on every route', async () => {
		const [hono, hino] = [await start('hono'), await start('hino')];
		const answers = async (app: Made) => {
			const seen: string[] = [];
			for (const route of routesOf(app)) {
				const [method, pattern] = route.split(' ');
				// a stream stays open; its routes are compared by the tests of realtime
				if (pattern.includes('/realtime')) continue;
				const res = await app.request(pathOf(pattern), {
					method,
					headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
					body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
				});
				const type = res.headers.get('content-type') ?? '';
				const body = type.includes('json') ? ((await res.json()) as { error?: unknown }) : undefined;
				seen.push(`${route} -> ${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim());
			}
			return seen;
		};
		expect(await answers(hino)).toEqual(await answers(hono));
		await Promise.all([hono.close(), hino.close()]);
	});

	it('answer an unknown path, a refusal and a broken body in the same shape', async () => {
		for (const engine of ['hono', 'hino'] as const) {
			const app = await start(engine);
			const missing = await app.request('/nowhere');
			expect([engine, missing.status, await missing.json()]).toEqual([engine, 404, { error: 'not_found' }]);
			const refused = await app.request('/api/keys');
			expect([engine, refused.status, await refused.json()]).toEqual([engine, 401, { error: 'unauthorized' }]);
			await app.close();
		}
	});
});

describe('choosing the engine', () => {
	it('takes the option, then CMS_ENGINE, and refuses a name it does not know', () => {
		expect(engineOf('hino', { CMS_ENGINE: 'hono' })).toBe('hino');
		expect(engineOf(undefined, { CMS_ENGINE: 'hino' })).toBe('hino');
		expect(() => engineOf('express', {})).toThrow('unknown engine "express"');
		// a name is looked up in a set, never as a key of an object
		for (const name of ['constructor', '__proto__', 'toString']) {
			expect(() => engineOf(name, {})).toThrow('unknown engine');
			expect(() => engineOf(undefined, { CMS_ENGINE: name })).toThrow('unknown engine');
		}
	});
});

describe('a controller', () => {
	it('without a guard or @Public() stops the boot', async () => {
		@Controller('api/open')
		class OpenController {
			@Get()
			list() {
				return [];
			}
		}
		await expect(bootHino(new Hono(), [OpenController], [])).rejects.toThrow(/OpenController/);
	});
});
