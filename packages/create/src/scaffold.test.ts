import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { importData, openDb } from '@brace-cms/api';
import { afterAll, describe, expect, it } from 'vitest';
import { collectionsOf, features, scaffold, templates, type Feature, type Options, type Template } from './scaffold.ts';

const base = (template: Template, extra: Partial<Options> = {}): Options => ({ name: 'my-site', template, example: true, features: [], types: true, pm: 'npm', version: '1.2.3', ...extra });

// generated files go in a folder here, so '@brace-cms/schema' resolves from this package
const tmp = mkdtempSync(join(import.meta.dirname, '..', '.tmp-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Loads the generated config the way the CLI would, with the package's name swapped for the workspace's. */
async function load(files: Record<string, string>, label: string) {
	const dir = join(tmp, label);
	for (const [path, text] of Object.entries(files)) {
		const file = join(dir, path);
		const { mkdirSync } = await import('node:fs');
		mkdirSync(join(file, '..'), { recursive: true });
		writeFileSync(file, path === 'cms.config.ts' ? text.replace("'@brace-cms/cms'", "'@brace-cms/schema'") : text);
	}
	return (await import(pathToFileURL(join(dir, 'cms.config.ts')).href)).default;
}

describe('scaffold', () => {
	for (const template of templates) {
		it(`${template}: the config loads and the example content imports without problems`, async () => {
			const files = scaffold(base(template));
			const config = await load(files, template);
			expect(config.collections.map((c: { slug: string }) => c.slug)).toEqual(collectionsOf[template]);
			const result = importData(openDb(':memory:'), config, JSON.parse(files['cms.seed.json']), { dryRun: true });
			expect(result.problems).toEqual([]);
			expect(result.created).toBeGreaterThan(0);
		});
	}

	it('the blog has no pages in its example content, and the blank one has only pages', () => {
		const slugs = (t: Template) => new Set(JSON.parse(scaffold(base(t))['cms.seed.json']).entries.map((e: { collection: string }) => e.collection));
		expect([...slugs('blog')].sort()).toEqual(['authors', 'posts']);
		expect([...slugs('blank')]).toEqual(['pages']);
	});

	it('has example pages with a body and example pages built from blocks', () => {
		const pages: { data: { body?: unknown; blocks?: unknown[] } }[] = JSON.parse(scaffold(base('blank'))['cms.seed.json']).entries;
		expect(pages.some((e) => e.data.body)).toBe(true);
		expect(pages.some((e) => e.data.blocks?.length)).toBe(true);
	});

	it('depends on the version it was given and names the project', () => {
		const pkg = JSON.parse(scaffold(base('blank'))['package.json']);
		expect(pkg.name).toBe('my-site');
		expect(pkg.dependencies['@brace-cms/cms']).toBe('^1.2.3');
		expect(pkg.scripts).toMatchObject({ dev: 'brace-cms dev', start: 'brace-cms', seed: 'brace-cms seed', types: 'brace-cms types' });
	});

	it('leaves out the seed file and script without example content, and the types script when asked', () => {
		const files = scaffold(base('blog', { example: false, types: false }));
		expect(files['cms.seed.json']).toBeUndefined();
		const pkg = JSON.parse(files['package.json']);
		expect(pkg.scripts.seed).toBeUndefined();
		expect(pkg.scripts.types).toBeUndefined();
	});

	it('every feature adds what it says, and the config still loads', async () => {
		const files = scaffold(base('site', { features: [...features] }));
		const pkg = JSON.parse(files['package.json']);
		expect(pkg.dependencies['@simplewebauthn/server']).toBeDefined();
		expect(pkg.dependencies.sharp).toBeDefined();
		expect(pkg.devDependencies.esbuild).toBeDefined();
		expect(pkg.scripts.build).toBe('brace-cms build');
		expect(files['cms.schema.json']).toBeDefined();
		for (const f of ['Dockerfile', '.dockerignore', 'fly.toml', 'Dockerfile.litestream', 'litestream.yml']) expect(files[f], f).toBeDefined();
		expect(files['fly.toml']).toContain('app = "my-site"');
		expect(files['cms.config.ts']).toContain('passkeys');
		expect(files['cms.config.ts']).toContain("type: 's3'");
		process.env.S3_BUCKET = 'b';
		process.env.S3_KEY_ID = 'k';
		process.env.S3_SECRET = 's';
		const config = await load(files, 'all-features');
		expect(config.collections.map((c: { slug: string }) => c.slug)).toEqual(collectionsOf.site);
	});

	it('adds nothing for a feature that was not chosen', () => {
		const files = scaffold(base('site'));
		expect(Object.keys(files).sort()).toEqual(['.gitignore', 'README.md', 'cms.config.ts', 'cms.seed.json', 'package.json', 'tsconfig.json']);
		const only = (f: Feature) => Object.keys(scaffold(base('blank', { features: [f] }))).filter((k) => !(k in files));
		expect(only('images')).toEqual([]);
		expect(only('litestream').sort()).toEqual(['.dockerignore', 'Dockerfile.litestream', 'litestream.yml']);
	});

	it('keeps its Docker files in step with examples/docker', () => {
		const here = (f: string) => readFileSync(new URL(`../templates/docker/${f}`, import.meta.url), 'utf8');
		const there = (f: string) => readFileSync(new URL(`../../../examples/docker/${f}`, import.meta.url), 'utf8');
		for (const f of ['Dockerfile', 'Dockerfile.litestream', 'litestream.yml', 'fly.toml']) expect(here(f), f).toBe(there(f));
	});
});
