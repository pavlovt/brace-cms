import { afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createCms } from './server.ts';

const key = Symbol.for('brace-cms.api');
const global = globalThis as Record<symbol, unknown>;
const env = { ...process.env };
const config = defineConfig({ collections: [] });
const loadAdmin = async () => ({ handler: ((_req: unknown, res: { end: (s: string) => void }) => res.end('admin')) as never });

afterEach(() => {
	delete global[key];
	for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
	Object.assign(process.env, env);
});

describe('the admin and the API in one process', () => {
	it('gives the admin the API handler, and takes it away on close', async () => {
		const cms = await createCms({ config, db: ':memory:', loadAdmin });
		const call = global[key] as (req: Request) => Promise<Response>;
		expect(typeof call).toBe('function');
		const res = await call(new Request('http://127.0.0.1:4000/api/auth/status'));
		expect(res.status).toBe(200);
		cms.close();
		expect(global[key]).toBeUndefined();
	});

	it('leaves it out when the admin is off', async () => {
		const cms = await createCms({ config, db: ':memory:', admin: false });
		expect(global[key]).toBeUndefined();
		cms.close();
	});
});
