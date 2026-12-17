import { describe, expect, it } from 'vitest';
import { checkAutomation, defineConfig, type Config } from './index.ts';

const config: Config = {
	collections: [
		{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] },
		{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] },
	],
	cache: { purge: { provider: 'url', url: 'https://cdn.example.com/purge' } },
};
const without: Config = { collections: config.collections };

const automation = (purge: unknown) => ({
	name: 'purge it',
	as: 'admin',
	on: { event: 'entry.published', collection: 'posts' },
	do: [{ purge }],
});
const issues = (purge: unknown, on: Config = config) => checkAutomation(automation(purge), on).join('; ');

describe('the purge action', () => {
	it('accepts tags, templated tags and collections', () => {
		expect(issues({ tags: ['brace', 'entry:posts:abc', 'page_1.x-y'] })).toBe('');
		expect(issues({ collections: ['posts', 'pages'] })).toBe('');
		expect(issues({ tags: ['entry:posts:{{entry.id}}'], collections: ['posts'] })).toBe('');
		expect(() =>
			defineConfig({ ...config, automations: [automation({ collections: ['posts'] }) as never] }),
		).not.toThrow();
	});

	it('needs a purge in the config', () => {
		expect(issues({ tags: ['brace'] }, without)).toBe('do[0]: purge needs cache.purge in the config');
		expect(() => defineConfig({ ...without, automations: [automation({ tags: ['brace'] }) as never] })).toThrow(
			/cache\.purge/,
		);
	});

	it('needs tags or collections, and nothing else', () => {
		const none = 'do[0]: purge needs tags or collections';
		expect(issues({})).toBe(none);
		expect(issues({ tags: [], collections: [] })).toBe(none);
		expect(issues(true)).toBe(none);
		expect(issues({ tags: ['brace'], more: 1 })).toBe('do[0]: purge has no key "more"');
	});

	it('refuses tags that are not header tokens', () => {
		for (const tag of ['a b', 'a,b', 'a\nb', 'é', 'a'.repeat(201), '{{', 'x{{entry.a b}}']) {
			expect(issues({ tags: [tag] })).toMatch(/is not a cache tag/);
		}
		expect(issues({ tags: 'brace' })).toBe('do[0]: purge.tags must be a list of tags');
		expect(issues({ tags: [1] })).toBe('do[0]: purge.tags must be a list of tags');
		expect(issues({ tags: Array.from({ length: 101 }, (_, i) => `t${i}`) })).toMatch(/at most 100/);
	});

	it('refuses collections that do not exist, without looking them up on a plain object', () => {
		expect(issues({ collections: ['nope'] })).toBe('do[0]: purge.collections: there is no collection "nope"');
		for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			expect(issues({ collections: [name] })).toMatch(/there is no collection/);
		}
		expect(issues({ collections: 'posts' })).toBe('do[0]: purge.collections must be a list of collections');
	});

	it('works with any trigger, also one without an entry', () => {
		const on = { event: 'schedule', every: 'day' };
		expect(checkAutomation({ ...automation({ tags: ['brace'] }), on }, config)).toEqual([]);
	});
});
