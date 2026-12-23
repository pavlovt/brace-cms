import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import config from './fixtures/config.ts';
import { generateOpenApi } from './openapi.ts';

type Operation = { operationId: string; parameters: { name: string; schema: any }[]; security: object[] };
type Spec = { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, any> } };

const spec = generateOpenApi(config, config.collections) as unknown as Spec;

describe('OpenAPI document', () => {
	it('is the same for the same config', async () => {
		await expect(`${JSON.stringify(spec, null, '\t')}\n`).toMatchFileSnapshot('./fixtures/openapi.json');
	});

	it('only refers to components it has, and names every operation once', () => {
		const refs = [...JSON.stringify(spec).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]);
		expect(refs.filter((name) => !(name in spec.components.schemas))).toEqual([]);
		const ids = Object.values(spec.paths).flatMap((methods) => Object.values(methods).map((o) => o.operationId));
		expect(ids).toHaveLength(new Set(ids).size);
	});

	it('follows the content model', () => {
		const post = spec.components.schemas['BlogPosts.Create'];
		expect(post.required).toContain('title');
		expect(post.required).not.toContain('slug');
		expect(spec.paths['/api/settings']).toHaveProperty('patch');
		expect(spec.paths).not.toHaveProperty('/api/settings/{id}');
	});

	it('gives each caller the collections it may read', async () => {
		const app = await createApp({ config, db: openDb(':memory:') });
		const anonymous = (await (await app.request('/api/openapi.json')).json()) as Spec;
		expect(anonymous.paths).toHaveProperty('/api/blog-posts');
		expect(anonymous.paths).not.toHaveProperty('/api/authors');
		const setup = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
		});
		const { token } = (await setup.json()) as { token: string };
		const all = (await (
			await app.request('/api/openapi.json', { headers: { authorization: `Bearer ${token}` } })
		).json()) as Spec;
		expect(all.paths).toHaveProperty('/api/authors');
	});
});
