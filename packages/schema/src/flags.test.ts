import { describe, expect, it } from 'vitest';
import {
	defineConfig,
	flagsCollection,
	flagsSlug,
	settingProblem,
	flagValueFits,
	looksSecret,
	maxFlags,
	validate,
	validateCustom,
	withSystemCollections,
	type Config,
	type Flag,
} from './index.ts';

const withFlags =
	(flags: unknown, extra: Partial<Config> = {}) =>
	() =>
		defineConfig({ collections: [], flags: flags as Flag[], ...extra });

describe('flags in the config', () => {
	it('accepts flags of every type, and an empty list', () => {
		expect(withFlags([])).not.toThrow();
		expect(
			withFlags([
				{ key: 'newCheckout', type: 'boolean', value: false, description: 'The new checkout', public: true },
				{ key: 'banner_text', type: 'string', value: '', production: true },
				{ key: 'perPage', type: 'number', value: 12 },
				{ key: 'limits', type: 'json', value: { a: [1, 2], b: null } },
				{ key: 'nothing', type: 'json', value: null },
			]),
		).not.toThrow();
	});

	it('leaves flags off unless they are configured', () => {
		expect(() => defineConfig({ collections: [{ slug: 'flags', fields: [] }] })).not.toThrow();
		expect(() => defineConfig({ collections: [{ slug: 'feature-flags', fields: [] }] })).not.toThrow();
	});

	it('rejects a list that is not a list', () => {
		expect(withFlags({ key: 'a' })).toThrow(/flags must be a list/);
		expect(withFlags([null])).toThrow(/flags: each flag must be an object/);
	});

	it('rejects bad keys', () => {
		for (const key of ['', '1abc', '_a', 'a-b', 'a b', 'a.b', 'é', 'a'.repeat(101), 5, undefined]) {
			expect(withFlags([{ key, type: 'boolean', value: true }]), String(key)).toThrow(/the key must/);
		}
	});

	it('rejects keys that plain objects already have', () => {
		for (const key of ['constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
			expect(withFlags([{ key, type: 'boolean', value: true }]), key).toThrow(/key is taken by JavaScript objects/);
		}
	});

	it('rejects a key used twice', () => {
		expect(
			withFlags([
				{ key: 'a', type: 'boolean', value: true },
				{ key: 'a', type: 'string', value: 'x' },
			]),
		).toThrow(/flag "a" is defined twice/);
		// keys that differ in case are two flags
		expect(
			withFlags([
				{ key: 'a', type: 'boolean', value: true },
				{ key: 'A', type: 'boolean', value: true },
			]),
		).not.toThrow();
	});

	it('rejects more than 500 flags', () => {
		const make = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `f${i}`, type: 'boolean', value: false }));
		expect(maxFlags).toBe(500);
		expect(withFlags(make(500))).not.toThrow();
		expect(withFlags(make(501))).toThrow(/at most 500 flags/);
	});

	it('rejects a type that is unknown', () => {
		expect(withFlags([{ key: 'a', type: 'date', value: true }])).toThrow(
			/type must be boolean, string, number or json/,
		);
		expect(withFlags([{ key: 'a', value: true }])).toThrow(/type must be/);
	});

	it('rejects a default value that is not of the type', () => {
		const bad: [string, unknown][] = [
			['boolean', 'true'],
			['boolean', 1],
			['boolean', undefined],
			['string', 5],
			['string', null],
			['number', '5'],
			['number', Number.NaN],
			['number', Number.POSITIVE_INFINITY],
			['json', undefined],
			['json', () => 1],
			['json', 10n],
		];
		for (const [type, value] of bad) {
			expect(withFlags([{ key: 'a', type, value }]), `${type} ${String(value)}`).toThrow(
				new RegExp(`flag "a": the value must be ${type === 'json' ? 'JSON' : `a ${type}`}`),
			);
		}
	});

	it('rejects a value that is not JSON all the way down', () => {
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		expect(withFlags([{ key: 'a', type: 'json', value: loop }])).toThrow(/the value must be JSON/);
		expect(withFlags([{ key: 'a', type: 'json', value: { f: () => 1 } }])).not.toThrow();
	});

	it('rejects bad extras', () => {
		expect(withFlags([{ key: 'a', type: 'boolean', value: true, description: 5 }])).toThrow(/description must be text/);
		expect(withFlags([{ key: 'a', type: 'boolean', value: true, description: 'x'.repeat(501) }])).toThrow(
			/description must be text of at most 500/,
		);
		expect(withFlags([{ key: 'a', type: 'boolean', value: true, public: 'yes' }])).toThrow(
			/public must be true or false/,
		);
		expect(withFlags([{ key: 'a', type: 'boolean', value: true, production: 1 }])).toThrow(
			/production must be true or false/,
		);
	});

	it('rejects a user collection that takes the place of the flags', () => {
		for (const slug of ['feature-flags', 'flags']) {
			expect(withFlags([], { collections: [{ slug, fields: [] }] }), slug).toThrow(
				new RegExp(`collection "${slug}": the slug is used by feature flags`),
			);
		}
		expect(withFlags([], { collections: [{ slug: 'feature-flag', fields: [] }] })).not.toThrow();
	});

	it('rejects a system collection that the config does not ask for', () => {
		expect(() => defineConfig({ collections: [{ slug: 'feature-flags', system: 'flags', fields: [] }] })).toThrow(
			/system collections are added by brace-cms/,
		);
		expect(withFlags([], { collections: [{ slug: 'other', system: 'flags', fields: [] }] })).toThrow(
			/system collections are added by brace-cms/,
		);
		expect(withFlags([], { collections: [{ slug: 'other', system: 'logs' as 'flags', fields: [] }] })).toThrow(
			/system must be "flags"/,
		);
	});
});

describe('flagValueFits', () => {
	it('checks a value against a type', () => {
		expect(flagValueFits('boolean', false)).toBe(true);
		expect(flagValueFits('boolean', 0)).toBe(false);
		expect(flagValueFits('string', '')).toBe(true);
		expect(flagValueFits('string', null)).toBe(false);
		expect(flagValueFits('number', 0)).toBe(true);
		expect(flagValueFits('number', Number.NaN)).toBe(false);
		expect(flagValueFits('json', [1, { a: 'b' }])).toBe(true);
		expect(flagValueFits('json', null)).toBe(true);
		expect(flagValueFits('json', undefined)).toBe(false);
		expect(flagValueFits('date', 'x')).toBe(false);
	});
});

describe('flagsCollection', () => {
	const collection = flagsCollection({ collections: [], flags: [] });
	const field = (name: string) => collection.fields.find((f) => f.name === name);

	it('is the feature-flags system collection', () => {
		expect(flagsSlug).toBe('feature-flags');
		expect(collection.slug).toBe('feature-flags');
		expect(collection.system).toBe('flags');
		expect(collection.useAsTitle).toBe('key');
		expect(collection.access?.read).toBeUndefined();
		expect(collection.fields.map((f) => f.name)).toEqual([
			'key',
			'description',
			'type',
			'value',
			'enabled',
			'public',
			'production',
			'overrides',
		]);
	});

	it('makes the key required and unique', () => {
		expect(field('key')).toMatchObject({ type: 'text', required: true, unique: true });
	});

	it('hides the value of a boolean flag', () => {
		expect(field('type')).toMatchObject({ type: 'select', required: true });
		expect(field('value')).toMatchObject({
			type: 'json',
			condition: { field: 'type', in: ['string', 'number', 'json'] },
		});
	});

	it('holds overrides per site and locale', () => {
		const overrides = field('overrides');
		expect(overrides).toMatchObject({ type: 'array' });
		expect(overrides?.type === 'array' && overrides.fields.map((f) => f.name)).toEqual([
			'site',
			'locale',
			'enabled',
			'value',
		]);
	});

	it('checks what a flag entry holds', async () => {
		const ok = async (doc: Record<string, unknown>) => {
			const result = validate(collection, doc);
			if (!result.ok) return result.issues;
			const custom = await validateCustom(collection, doc);
			return Object.keys(custom).length ? custom : null;
		};
		expect(await ok({ key: 'beta', type: 'boolean', enabled: true })).toBeNull();
		expect(await ok({ key: 'perPage', type: 'number', value: 12, enabled: true })).toBeNull();
		expect(await ok({ key: 'perPage', type: 'number', value: 'twelve' })).toMatchObject({ value: expect.any(Array) });
		expect(await ok({ key: 'perPage', type: 'string', value: 5 })).toMatchObject({ value: expect.any(Array) });
		// the value of a boolean flag is hidden, so it isn't checked
		expect(await ok({ key: 'beta', type: 'boolean', value: 'x' })).toBeNull();
		expect(await ok({ key: 'a', type: 'json', value: { a: 1 } })).toBeNull();
		for (const key of ['', '1a', '_a', 'a-b', 'a b', 'constructor']) {
			expect(await ok({ key, type: 'boolean' }), key).toMatchObject({ key: expect.any(Array) });
		}
		expect(
			await ok({ key: 'n', type: 'number', value: 1, overrides: [{ site: 'x', enabled: true, value: 'no' }] }),
		).toMatchObject({ overrides: expect.any(Array) });
		expect(
			await ok({ key: 'n', type: 'number', value: 1, overrides: [{ site: 'x', enabled: true, value: 2 }] }),
		).toBeNull();
		expect(await ok({ key: 'n', type: 'boolean', overrides: [{ locale: 'bg', enabled: false }] })).toBeNull();
	});

	it('offers the sites and locales the config has', () => {
		const plain = flagsCollection({ collections: [], flags: [] });
		const overrides = plain.fields.find((f) => f.name === 'overrides');
		expect(overrides?.type === 'array' && overrides.fields.find((f) => f.name === 'site')?.type).toBe('text');
		expect(plain.shared).toBeUndefined();

		const config: Config = {
			collections: [],
			flags: [],
			sites: [{ name: 'main' }, { name: 'shop' }],
			localization: { locales: ['en', 'bg'] },
		};
		const rich = flagsCollection(config);
		const rows = rich.fields.find((f) => f.name === 'overrides');
		const inner = rows?.type === 'array' ? rows.fields : [];
		expect(inner.find((f) => f.name === 'site')).toMatchObject({
			type: 'select',
			options: [{ value: 'main' }, { value: 'shop' }],
		});
		expect(inner.find((f) => f.name === 'locale')).toMatchObject({
			type: 'select',
			options: [{ value: 'en' }, { value: 'bg' }],
		});
		// one set of flags for all sites; an override names the site
		expect(rich.shared).toBe(true);
	});
});

describe('withSystemCollections', () => {
	it('leaves a config without flags as it is', () => {
		const config: Config = { collections: [{ slug: 'posts', fields: [] }] };
		expect(withSystemCollections(config)).toBe(config);
	});

	it('adds the flags collection, once', () => {
		const config = defineConfig({ collections: [{ slug: 'posts', fields: [] }], flags: [] });
		const withSystem = withSystemCollections(config);
		expect(withSystem).not.toBe(config);
		expect(withSystem.collections.map((c) => c.slug)).toEqual(['posts', 'feature-flags']);
		expect(config.collections.map((c) => c.slug)).toEqual(['posts']);
		expect(withSystemCollections(withSystem)).toBe(withSystem);
		expect(withSystem.flags).toBe(config.flags);
	});

	it('gives a collection list that defineConfig accepts', () => {
		const config = defineConfig({
			collections: [{ slug: 'posts', fields: [] }],
			flags: [{ key: 'beta', type: 'boolean', value: false }],
			sites: [{ name: 'main' }],
			localization: { locales: ['en', 'bg'] },
		});
		expect(() => defineConfig(withSystemCollections(config))).not.toThrow();
	});

	it('lets a custom role name the flags collection, which only exists with flags', () => {
		const roles = { flagger: { collections: { [flagsSlug]: ['update' as const, 'publish' as const] } } };
		expect(withFlags([], { roles })).not.toThrow();
		expect(() => defineConfig({ collections: [], roles })).toThrow('unknown collection "feature-flags"');
	});
});

describe('looksSecret', () => {
	it('spots a key that names a secret', () => {
		for (const key of [
			'apiKey',
			'api_key',
			'API_KEY',
			'stripeSecret',
			'authToken',
			'dbPassword',
			'private_key',
			'credentials',
		]) {
			expect(looksSecret(key, 'x'), key).toBe(true);
			expect(looksSecret(key), key).toBe(true);
		}
		for (const key of ['newCheckout', 'perPage', 'banner_text', 'monkey']) {
			expect(looksSecret(key, 'x'), key).toBe(false);
		}
	});

	it('does not suspect a switch or a count for its name', () => {
		expect(looksSecret('refreshToken', true)).toBe(false);
		expect(looksSecret('tokenLimit', 5)).toBe(false);
	});

	it('spots a value that looks like a secret', () => {
		const values = [
			['sk_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join(''),
			['ghp_', 'a'.repeat(36)].join(''),
			['xoxb-', '1234567890-abcdefghij'].join(''),
			['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
			['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'abcdefghijk'].join('.'),
			'-----BEGIN PRIVATE KEY-----\nabc',
			'Bearer abcdefghijklmnop',
			'q8Zr5tLw0Xv3Nn7Bc2Hd9Fg4Js6Km1Pa',
		];
		for (const value of values) expect(looksSecret('note', value), value).toBe(true);
		expect(looksSecret('note', { nested: [{ deep: values[0] }] })).toBe(true);
	});

	it('leaves ordinary values alone', () => {
		for (const value of ['hello world', 'Free shipping over 50 euro', 'https://example.com/a/b', '', 'blue', 'a-b-c'])
			expect(looksSecret('note', value), value).toBe(false);
		expect(looksSecret('note', 12)).toBe(false);
		expect(looksSecret('note', null)).toBe(false);
		expect(looksSecret('note', { a: [1, 'two'] })).toBe(false);
	});
});

describe('settingProblem', () => {
	it('checks the sender address', () => {
		for (const ok of ['a@b.test', 'Site <a@b.test>', '']) expect(settingProblem('emailFrom', ok)).toBeUndefined();
		for (const bad of ['a', 'a@b', 'a@b.test\nBcc: c@d.test', 'Site <>', 5])
			expect(settingProblem('emailFrom', bad)).toBeDefined();
	});
	it('checks the site address', () => {
		for (const ok of ['https://a.test', 'http://localhost:3000/cms', ''])
			expect(settingProblem('siteUrl', ok)).toBeUndefined();
		for (const bad of ['a.test', 'ftp://a.test', 'https://u:p@a.test', 'https://a.test?x=1', 'https://a.test#x'])
			expect(settingProblem('siteUrl', bad)).toBeDefined();
	});
});
