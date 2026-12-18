import { describe, expect, it } from 'vitest';
import { defineConfig, withSystemCollections } from '@brace-cms/schema';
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

	it('type the flags and leave the system collections out', () => {
		const config = defineConfig({
			collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] }],
			flags: [
				{ key: 'newCheckout', type: 'boolean', value: false },
				{ key: 'banner', type: 'string', value: '' },
				{ key: 'perPage', type: 'number', value: 12 },
				{ key: 'layout', type: 'json', value: {} },
			],
		});
		for (const withSystem of [config, withSystemCollections(config)]) {
			const out = generateTypes(withSystem);
			expect(out).toContain(
				'\tflags: {\n\t\tnewCheckout: boolean;\n\t\tbanner: string;\n\t\tperPage: number;\n\t\tlayout: unknown;\n\t};',
			);
			expect(out).not.toMatch(/feature-flags|FeatureFlags/);
			expect(out).toContain('export interface Pages {');
		}
		expect(generateTypes(defineConfig({ collections: [] }))).not.toContain('flags');
	});

	it('refuse a collection whose type name is taken', () => {
		const clash = (slugs: string[]) => () =>
			generateTypes(defineConfig({ collections: slugs.map((slug) => ({ slug, fields: [] })) }));
		expect(clash(['schema'])).toThrow(/Schema is taken/);
		expect(clash(['a-b', 'a--b'])).toThrow(/AB is taken/);
	});
});
