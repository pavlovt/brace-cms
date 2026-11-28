import { describe, expect, it } from 'vitest';
import { defineConfig, fieldLabel, slugify, validate, validateCustom, type Collection } from './index.ts';

const posts: Collection = {
	slug: 'posts',
	useAsTitle: 'title',
	fields: [
		{ name: 'title', type: 'text', required: true, maxLength: 10 },
		{ name: 'views', type: 'number', min: 0 },
		{ name: 'published', type: 'date' },
		{ name: 'kind', type: 'select', options: [{ value: 'news' }, { value: 'blog' }] },
		{ name: 'author', type: 'relation', to: 'authors' },
		{ name: 'tags', type: 'relation', to: 'tags', many: true },
	],
};

describe('defineConfig', () => {
	it('accepts a valid config', () => {
		const config = {
			collections: [posts, { slug: 'authors', fields: [] }, { slug: 'tags', fields: [] }],
		};
		expect(defineConfig(config)).toBe(config);
	});

	it('rejects a relation to an unknown collection', () => {
		expect(() => defineConfig({ collections: [posts] })).toThrow(/unknown collection "authors"/);
	});

	it('rejects duplicate fields and bad slugs', () => {
		expect(() =>
			defineConfig({
				collections: [{ slug: 'a', fields: [{ name: 'x', type: 'text' }, { name: 'x', type: 'text' }] }],
			}),
		).toThrow(/defined twice/);
		expect(() => defineConfig({ collections: [{ slug: 'Bad Slug', fields: [] }] })).toThrow(/slug/);
	});

	it('rejects slugs the API or the admin use', () => {
		for (const slug of ['collections', 'auth', 'keys', 'login', 'setup', 'backups']) {
			expect(() => defineConfig({ collections: [{ slug, fields: [] }] })).toThrow(/reserved/);
		}
	});

	it('accepts only public as the read access', () => {
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', access: { read: 'public' }, fields: [] }] }),
		).not.toThrow();
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', access: { read: 'everyone' as 'public' }, fields: [] }] }),
		).toThrow(/access.read/);
	});

	it('rejects useAsTitle that is not a field', () => {
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', useAsTitle: 'nope', fields: [] }] }),
		).toThrow(/useAsTitle/);
	});
});

describe('validate', () => {
	it('accepts a valid document', () => {
		const result = validate(posts, {
			title: 'Hello',
			views: 3,
			published: '2026-11-28',
			kind: 'news',
			author: 'a1',
			tags: ['t1', 't2'],
		});
		expect(result.ok).toBe(true);
	});

	it('reports problems per field', () => {
		const result = validate(posts, { title: '', views: -1, kind: 'other', extra: 1 });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(Object.keys(result.issues).sort()).toEqual(['extra', 'kind', 'title', 'views']);
	});

	it('requires required fields unless partial', () => {
		expect(validate(posts, {}).ok).toBe(false);
		expect(validate(posts, {}, { partial: true }).ok).toBe(true);
	});

	it('lets null clear an optional field', () => {
		expect(validate(posts, { title: 'x', views: null }).ok).toBe(true);
		expect(validate(posts, { title: null }).ok).toBe(false);
	});
});

describe('messages', () => {
	it('are short and readable', () => {
		const result = validate(posts, { title: '', views: -1, extra: 1 });
		expect(result).toEqual({
			ok: false,
			issues: { title: ['Required'], views: ['Must be at least 0'], extra: ['Unknown field'] },
		});
		expect(validate(posts, {})).toEqual({ ok: false, issues: { title: ['Required'] } });
	});
});

describe('fieldLabel', () => {
	it('turns the name into words when there is no label', () => {
		expect(fieldLabel({ name: 'publishedOn', type: 'date' })).toBe('Published on');
		expect(fieldLabel({ name: 'read_time', type: 'number' })).toBe('Read time');
		expect(fieldLabel({ name: 'x', type: 'text', label: 'Custom' })).toBe('Custom');
	});
});

describe('slugify', () => {
	it('makes URL-safe names', () => {
		expect(slugify('Hello, World!')).toBe('hello-world');
		expect(slugify('Café crème')).toBe('cafe-creme');
		expect(slugify('  --x--  ')).toBe('x');
	});

	it('writes Bulgarian in Latin letters and keeps other scripts', () => {
		expect(slugify('Здравей, свят — щастие')).toBe('zdravey-svyat-shtastie');
		expect(slugify('مرحبا بالعالم')).toBe('مرحبا-بالعالم');
	});
});

describe('more field types', () => {
	const kinds: Collection = {
		slug: 'kinds',
		useAsTitle: 'title',
		fields: [
			{ name: 'title', type: 'text' },
			{ name: 'slug', type: 'slug' },
			{ name: 'email', type: 'email' },
			{ name: 'site', type: 'url' },
			{ name: 'meta', type: 'json' },
			{ name: 'tint', type: 'color' },
			{ name: 'at', type: 'datetime' },
		],
	};
	const issues = (doc: Record<string, unknown>) => {
		const result = validate(kinds, doc);
		return result.ok ? {} : result.issues;
	};

	it('accepts good values and normalises some', () => {
		const result = validate(kinds, {
			slug: 'hello-world',
			email: ' a@example.com ',
			site: 'https://example.com',
			meta: { any: ['json', 1] },
			tint: '#ABCDEF',
			at: '2026-11-28T12:00:00+02:00',
		});
		expect(result).toEqual({
			ok: true,
			data: {
				slug: 'hello-world',
				email: 'a@example.com',
				site: 'https://example.com',
				meta: { any: ['json', 1] },
				tint: '#abcdef',
				at: '2026-11-28T10:00:00.000Z',
			},
		});
	});

	it('rejects bad values', () => {
		expect(Object.keys(issues({
			slug: 'Hello World',
			email: 'nope',
			site: 'javascript:alert(1)',
			tint: 'red',
			at: '2026-11-28 12:00',
		})).sort()).toEqual(['at', 'email', 'site', 'slug', 'tint']);
		expect(issues({ slug: 'a--b' })).toHaveProperty('slug');
	});

	it('requires a required JSON value', () => {
		const c: Collection = { slug: 'c', fields: [{ name: 'meta', type: 'json', required: true }] };
		expect(validate(c, {}).ok).toBe(false);
		expect(validate(c, { meta: null }).ok).toBe(false);
		expect(validate(c, { meta: false }).ok).toBe(true);
	});
});

describe('defineConfig for the new options', () => {
	it('needs a source for a slug', () => {
		expect(() => defineConfig({ collections: [{ slug: 'a', fields: [{ name: 's', type: 'slug' }] }] })).toThrow(/needs `from`/);
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 's', type: 'slug', from: 'nope' }] }] }),
		).toThrow(/unknown field "nope"/);
	});

	it('allows unique only where values compare', () => {
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'b', type: 'boolean', unique: true }] }] }),
		).toThrow(/can't be unique/);
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'e', type: 'email', unique: true }] }] }),
		).not.toThrow();
	});
});

describe('validateCustom', () => {
	it('collects the messages of failing validators', async () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				{ name: 'a', type: 'number', validate: (value) => (Number(value) % 2 === 0 ? true : 'Must be even') },
				{ name: 'b', type: 'text', validate: async (value, doc) => (value === doc.a ? 'Same as a' : undefined) },
			],
		};
		expect(await validateCustom(c, { a: 2, b: 'x' })).toEqual({});
		expect(await validateCustom(c, { a: 3, b: 3 })).toEqual({ a: ['Must be even'], b: ['Same as a'] });
	});
});
