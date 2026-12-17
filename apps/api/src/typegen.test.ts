import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import config from './fixtures/config.ts';
import { generateTypes } from './typegen.ts';

describe('generated types', () => {
	it('match the fixture, which client.test.ts type-checks', async () => {
		await expect(generateTypes(config)).toMatchFileSnapshot('./fixtures/cms-types.ts');
	});

	it('leave out what a config doesn’t have', () => {
		const out = generateTypes(
			defineConfig({ collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] }] }),
		);
		expect(out).toContain('export type Locale = never;');
		expect(out).toContain('export type Site = never;');
		expect(out).toContain('export interface Pages {');
		expect(out).not.toContain('<D');
	});

	it('refuse a collection whose type name is taken', () => {
		const clash = (slugs: string[]) => () =>
			generateTypes(defineConfig({ collections: slugs.map((slug) => ({ slug, fields: [] })) }));
		expect(clash(['schema'])).toThrow(/Schema is taken/);
		expect(clash(['a-b', 'a--b'])).toThrow(/AB is taken/);
	});
});
