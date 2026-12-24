import { describe, expect, it } from 'vitest';
import {
	conditionMet,
	defineConfig,
	fieldLabel,
	fillRowIds,
	isEmpty,
	isPerSite,
	localeInfo,
	localize,
	publishStage,
	renderRichText,
	richTextToText,
	richTextFiles,
	siteInfo,
	slugify,
	textDirection,
	validate,
	validateCustom,
	detailsOf,
	issueDetail,
	type Collection,
	type Field,
	type Workflow,
	listHooks,
	seoFields,
	fromSchema,
	checkAutomation,
	themeCss,
	textOn,
	type Config,
	type CachePurge,
} from './index.ts';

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
				collections: [
					{
						slug: 'a',
						fields: [
							{ name: 'x', type: 'text' },
							{ name: 'x', type: 'text' },
						],
					},
				],
			}),
		).toThrow(/defined twice/);
		expect(() => defineConfig({ collections: [{ slug: 'Bad Slug', fields: [] }] })).toThrow(/slug/);
	});

	it('rejects slugs the API or the admin use', () => {
		for (const slug of [
			'collections',
			'auth',
			'keys',
			'login',
			'setup',
			'backups',
			'media',
			'uploads',
			'webhooks',
			'schedules',
			'releases',
			'users',
			'invite',
			'audit',
			'account',
		]) {
			expect(() => defineConfig({ collections: [{ slug, fields: [] }] })).toThrow(/reserved/);
		}
	});

	it('takes only exact origins for CORS', () => {
		const collections = [{ slug: 'posts', fields: [] }];
		expect(() =>
			defineConfig({ collections, cors: { origins: ['https://www.example.com', 'http://localhost:5173'] } }),
		).not.toThrow();
		for (const origin of ['*', 'example.com', 'https://example.com/', 'https://example.com/blog']) {
			expect(() => defineConfig({ collections, cors: { origins: [origin] } })).toThrow(/cors/);
		}
	});

	it('checks roles of your own', () => {
		const collections = [{ slug: 'posts', fields: [] }];
		expect(() =>
			defineConfig({ collections, roles: { translator: { collections: { posts: ['read', 'update'] } } } }),
		).not.toThrow();
		expect(() => defineConfig({ collections, roles: { editor: { collections: {} } } })).toThrow(/built in/);
		expect(() => defineConfig({ collections, roles: { 'Bad Name': { collections: {} } } })).toThrow(/name must match/);
		expect(() => defineConfig({ collections, roles: { t: { collections: { pages: ['read'] } } } })).toThrow(
			/unknown collection "pages"/,
		);
		expect(() => defineConfig({ collections, roles: { t: { collections: { posts: ['write' as 'read'] } } } })).toThrow(
			/unknown action "write"/,
		);
	});

	it('reserves createdBy as a field name', () => {
		expect(() => defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'createdBy', type: 'text' }] }] })).toThrow(
			/reserved/,
		);
	});

	it('accepts only public as the read access', () => {
		expect(() => defineConfig({ collections: [{ slug: 'a', access: { read: 'public' }, fields: [] }] })).not.toThrow();
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', access: { read: 'everyone' as 'public' }, fields: [] }] }),
		).toThrow(/access.read/);
	});

	it('checks access rules', () => {
		const rule = () => true;
		expect(() =>
			defineConfig({
				collections: [
					{
						slug: 'a',
						access: { read: rule, create: rule, update: rule, delete: rule, publish: rule },
						fields: [{ name: 'x', type: 'text', access: { read: rule, update: rule } }],
					},
				],
			}),
		).not.toThrow();
		const bad = (access: object) => () => defineConfig({ collections: [{ slug: 'a', access, fields: [] }] });
		expect(bad({ write: rule })).toThrow(/unknown access rule "write"/);
		expect(bad({ update: 'public' })).toThrow(/access.update must be a function/);
		const field = (access: object) => () =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'x', type: 'text', access } as Field] }] });
		expect(field({ delete: rule })).toThrow(/unknown access rule "delete"/);
		expect(field({ read: true })).toThrow(/must be a function/);
		expect(() =>
			defineConfig({
				collections: [
					{
						slug: 'a',
						fields: [{ name: 'g', type: 'group', fields: [{ name: 'x', type: 'text', access: { read: rule } }] }],
					},
				],
			}),
		).toThrow(/only at the top level/);
	});

	it('checks how long the audit log is kept', () => {
		expect(() => defineConfig({ collections: [], audit: { days: 30 } })).not.toThrow();
		expect(() => defineConfig({ collections: [], audit: { days: 0 } })).toThrow(/audit.days/);
	});

	it('checks how many backups are kept', () => {
		expect(() => defineConfig({ collections: [], backups: { keep: 7 } })).not.toThrow();
		expect(() => defineConfig({ collections: [], backups: { keep: false } })).not.toThrow();
		for (const keep of [0, 1.5, true, '7']) {
			expect(() => defineConfig({ collections: [], backups: { keep: keep as number } }), String(keep)).toThrow(
				/backups.keep/,
			);
		}
	});

	it('checks how many publish versions and how many days of deliveries are kept', () => {
		expect(() =>
			defineConfig({ collections: [], versions: { keepPublished: 20 }, webhooks: { keepDays: 7 } }),
		).not.toThrow();
		expect(() =>
			defineConfig({ collections: [], versions: { keepPublished: false }, webhooks: { keepDays: false } }),
		).not.toThrow();
		for (const keep of [0, 1.5, true, '7']) {
			expect(
				() => defineConfig({ collections: [], versions: { keepPublished: keep as number } }),
				String(keep),
			).toThrow(/versions.keepPublished/);
			expect(() => defineConfig({ collections: [], webhooks: { keepDays: keep as number } }), String(keep)).toThrow(
				/webhooks.keepDays/,
			);
		}
	});

	it('checks webhooks.allowPrivate', () => {
		expect(() => defineConfig({ collections: [], webhooks: { allowPrivate: true } })).not.toThrow();
		expect(() => defineConfig({ collections: [], webhooks: { allowPrivate: 'yes' as unknown as boolean } })).toThrow(
			/webhooks.allowPrivate/,
		);
	});

	it('checks cache.purge', () => {
		const withPurge =
			(purge: unknown, extra: Partial<Config> = {}) =>
			() =>
				defineConfig({ collections: [], cache: { purge: purge as CachePurge }, ...extra });
		expect(withPurge({ provider: 'cloudflare', zoneId: '023e105f4ecef8ad9ca31a8372d0c353' })).not.toThrow();
		expect(withPurge({ provider: 'cloudflare', zoneId: 'abc', tokenEnv: 'CF_PURGE_TOKEN' })).not.toThrow();
		expect(withPurge({ provider: 'fastly', serviceId: 'SU1Z0isxPaozGVKXdv0eY' })).not.toThrow();
		expect(withPurge({ provider: 'url', url: 'https://cdn.example.com/purge' })).not.toThrow();
		expect(
			withPurge({
				provider: 'url',
				url: 'http://localhost:6081/',
				method: 'purge',
				headers: { 'x-token': '{env:VARNISH_TOKEN}', 'xkey-purge': 'all' },
				body: '{"keys":{tagsJson}}',
				tagsPerRequest: 50,
			}),
		).not.toThrow();
		expect(
			withPurge({ provider: 'url', url: 'http://varnish:6081/' }, { webhooks: { allowPrivate: true } }),
		).not.toThrow();

		expect(withPurge({ provider: 'akamai' })).toThrow(/cache.purge.provider/);
		expect(withPurge({ provider: 'cloudflare', zoneId: '' })).toThrow(/cache.purge.zoneId/);
		expect(withPurge({ provider: 'cloudflare', zoneId: '../accounts' })).toThrow(/cache.purge.zoneId/);
		expect(withPurge({ provider: 'fastly' })).toThrow(/cache.purge.serviceId/);
		expect(withPurge({ provider: 'fastly', serviceId: 'a', tokenEnv: 'fastly-token' })).toThrow(/cache.purge.tokenEnv/);
		expect(withPurge({ provider: 'url', url: '' })).toThrow(/cache.purge.url/);
		expect(withPurge({ provider: 'url', url: 'ftp://cdn.example.com/' })).toThrow(/cache.purge.url/);
		expect(withPurge({ provider: 'url', url: 'http://cdn.example.com/purge' })).toThrow(/cache.purge.url/);
		expect(withPurge({ provider: 'url', url: 'https://a.example.com/', method: 'CONNECT' })).toThrow(
			/cache.purge.method/,
		);
		expect(withPurge({ provider: 'url', url: 'https://a.example.com/', headers: { 'bad header': 'x' } })).toThrow(
			/cache.purge.headers/,
		);
		expect(withPurge({ provider: 'url', url: 'https://a.example.com/', headers: { host: 'x' } })).toThrow(
			/cache.purge.headers/,
		);
		expect(withPurge({ provider: 'url', url: 'https://a.example.com/', headers: { a: 'x\r\nb: y' } })).toThrow(
			/cache.purge.headers/,
		);
		expect(withPurge({ provider: 'url', url: 'https://a.example.com/', headers: { a: '{env:lower}' } })).toThrow(
			/cache.purge.headers/,
		);
		expect(withPurge({ provider: 'url', url: 'https://a.example.com/', body: 5 })).toThrow(/cache.purge.body/);
		for (const size of [0, 1.5, '10', 1001]) {
			expect(withPurge({ provider: 'url', url: 'https://a.example.com/', tagsPerRequest: size }), String(size)).toThrow(
				/cache.purge.tagsPerRequest/,
			);
		}
	});

	it('checks workflows', () => {
		const withWorkflow = (workflow: Workflow) => () =>
			defineConfig({ collections: [{ slug: 'a', workflow, fields: [] }], roles: { reviewer: { collections: {} } } });
		expect(
			withWorkflow({ stages: [{ name: 'draft' }, { name: 'approved', roles: ['reviewer', 'editor'] }] }),
		).not.toThrow();
		expect(withWorkflow({ stages: [] })).toThrow(/at least one stage/);
		expect(withWorkflow({ stages: [{ name: 'In review' }] })).toThrow(/must match/);
		expect(withWorkflow({ stages: [{ name: 'a' }, { name: 'a' }] })).toThrow(/defined twice/);
		expect(withWorkflow({ stages: [{ name: 'a', roles: ['owner'] }] })).toThrow(/unknown role "owner"/);
		expect(withWorkflow({ stages: [{ name: 'a' }], publishAt: 'b' })).toThrow(/publishAt "b" is not a stage/);
		expect(publishStage({ stages: [{ name: 'a' }, { name: 'b' }] })).toBe('b');
		expect(publishStage({ stages: [{ name: 'a' }, { name: 'b' }], publishAt: 'a' })).toBe('a');
	});

	it('rejects a relation to a singleton', () => {
		expect(() =>
			defineConfig({
				collections: [
					{ slug: 'settings', single: true, fields: [] },
					{ slug: 'a', fields: [{ name: 's', type: 'relation', to: 'settings' }] },
				],
			}),
		).toThrow(/has a single entry/);
	});

	it('rejects useAsTitle that is not a field', () => {
		expect(() => defineConfig({ collections: [{ slug: 'a', useAsTitle: 'nope', fields: [] }] })).toThrow(/useAsTitle/);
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

	it('keeps the marks that are part of a letter, as in Hindi, Thai and Japanese', () => {
		expect(slugify('हिन्दी')).toBe('हिन्दी');
		expect(slugify('ภาษาที่ดี')).toBe('ภาษาที่ดี');
		expect(slugify('がんばる 한글')).toBe('がんばる-한글');
		expect(slugify('Ελλάδα, crème')).toBe('ελλαδα-creme');
	});

	it('makes only what a slug field accepts', () => {
		const c: Collection = { slug: 'c', fields: [{ name: 'slug', type: 'slug' }] };
		for (const title of ['ラーメン', '人々', 'हिन्दी', 'Brand™', 'I ❤️ 1️⃣ \u0301x', 'がんばる']) {
			expect(validate(c, { slug: slugify(title) }).ok, title).toBe(true);
		}
		// slugs stored before stay valid: letters without their marks, and Korean taken apart
		for (const slug of ['hello-world', 'हनद', '한글'.normalize('NFD'), 'かんはる']) {
			expect(validate(c, { slug }).ok, slug).toBe(true);
		}
		for (const slug of ['\u0301a', 'a-\u0301', 'a--b', 'Ab']) expect(validate(c, { slug }).ok, slug).toBe(false);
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
		expect(
			Object.keys(
				issues({
					slug: 'Hello World',
					email: 'nope',
					site: 'javascript:alert(1)',
					tint: 'red',
					at: '2026-11-28 12:00',
				}),
			).sort(),
		).toEqual(['at', 'email', 'site', 'slug', 'tint']);
		expect(issues({ slug: 'a--b' })).toHaveProperty('slug');
	});

	it('refuses a day that does not exist, instead of moving it to the next month', () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				{ name: 'day', type: 'date' },
				{ name: 'at', type: 'datetime' },
			],
		};
		for (const day of ['2026-02-31', '2026-02-29', '2100-02-29', '2026-04-31']) {
			expect(validate(c, { day, at: `${day}T10:00:00Z` }), day).toEqual({
				ok: false,
				issues: { day: ['Must be a date (YYYY-MM-DD)'], at: ['Must be an ISO 8601 date and time'] },
			});
		}
		for (const day of ['2024-02-29', '2000-02-29', '2026-12-31']) {
			expect(validate(c, { day, at: `${day}T23:00:00-05:00` }).ok, day).toBe(true);
		}
		expect(validate(c, { day: 'nope' })).toEqual({ ok: false, issues: { day: ['Must be a date (YYYY-MM-DD)'] } });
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
		expect(() => defineConfig({ collections: [{ slug: 'a', fields: [{ name: 's', type: 'slug' }] }] })).toThrow(
			/needs `from`/,
		);
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 's', type: 'slug', from: 'nope' }] }] }),
		).toThrow(/unknown field "nope"/);
	});

	it('takes true or false for an upload field of private files', () => {
		const withPrivate = (value: unknown) =>
			defineConfig({
				collections: [{ slug: 'a', fields: [{ name: 'f', type: 'upload', private: value as boolean }] }],
			});
		expect(() => withPrivate(true)).not.toThrow();
		expect(() => withPrivate(false)).not.toThrow();
		expect(() => withPrivate('yes')).toThrow(/private must be true or false/);
	});

	it('allows unique only where values compare', () => {
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'b', type: 'boolean', unique: true }] }] }),
		).toThrow(/can't be unique/);
		expect(() =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'e', type: 'email', unique: true }] }] }),
		).not.toThrow();
	});

	it('refuses a lower bound above its upper bound', () => {
		const withField = (field: Field) => defineConfig({ collections: [{ slug: 'a', fields: [field] }] });
		const rows = (minRows: number, maxRows: number): Field => ({
			name: 'r',
			type: 'array',
			minRows,
			maxRows,
			fields: [{ name: 'x', type: 'text' }],
		});
		expect(() => withField({ name: 'n', type: 'number', min: 10, max: 1 })).toThrow(/min is above max/);
		expect(() => withField(rows(3, 1))).toThrow(/minRows is above maxRows/);
		expect(() =>
			withField({ name: 'b', type: 'blocks', minRows: 3, maxRows: 1, blocks: [{ slug: 'hero', fields: [] }] }),
		).toThrow(/minRows is above maxRows/);
		expect(() => withField({ name: 'n', type: 'number', min: 1, max: 1 })).not.toThrow();
		expect(() => withField(rows(1, 1))).not.toThrow();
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

describe('groups, arrays and conditions', () => {
	const page: Collection = {
		slug: 'pages',
		fields: [
			{ name: 'kind', type: 'select', options: [{ value: 'text' }, { value: 'video' }] },
			{ name: 'videoUrl', type: 'url', required: true, condition: { field: 'kind', equals: 'video' } },
			{
				name: 'seo',
				type: 'group',
				fields: [
					{ name: 'title', type: 'text', required: true },
					{ name: 'noindex', type: 'boolean' },
				],
			},
			{
				name: 'links',
				type: 'array',
				maxRows: 2,
				fields: [
					{ name: 'label', type: 'text', required: true },
					{ name: 'href', type: 'url' },
				],
			},
		],
	};
	const issues = (doc: unknown, options?: { partial?: boolean }) => {
		const result = validate(page, doc, options);
		return result.ok ? {} : result.issues;
	};

	it('reports nested problems by path', () => {
		expect(
			issues({
				seo: {},
				links: [{ label: '' }, { id: 'a', label: 'ok', href: 'nope' }, { label: 'c' }],
			}),
		).toEqual({
			'seo.title': ['Required'],
			'links.0.label': ['Required'],
			'links.1.href': ['Must be a URL starting with http:// or https://'],
			links: ['At most 2 rows'],
		});
		expect(issues({ seo: { title: 't' }, links: [{ label: 'x', extra: 1 }] })).toEqual({
			'links.0.extra': ['Unknown field'],
		});
	});

	it('treats a missing group or array as an empty one', () => {
		expect(issues({})).toEqual({ 'seo.title': ['Required'] });
		expect(validate(page, { seo: { title: 't' } })).toEqual({
			ok: true,
			data: { seo: { title: 't' }, links: [] },
		});
	});

	it('replaces a group or array whole in a partial update', () => {
		expect(validate(page, { seo: { title: 'y' } }, { partial: true })).toEqual({
			ok: true,
			data: { seo: { title: 'y' } },
		});
		expect(issues({ seo: {} }, { partial: true })).toEqual({ 'seo.title': ['Required'] });
	});

	it('requires a conditional field only while its condition holds', () => {
		expect(issues({ kind: 'text', seo: { title: 'x' } })).toEqual({});
		expect(issues({ kind: 'video', seo: { title: 'x' } })).toEqual({ videoUrl: ['Required'] });
		expect(issues({ kind: 'video', videoUrl: 'https://example.com/v', seo: { title: 'x' } })).toEqual({});
	});

	it('reports every missing value in one round, as Required', () => {
		expect(
			issues({
				kind: 'video',
				videoUrl: null,
				seo: { title: null },
				links: [{ id: 'a', label: null, href: null }],
			}),
		).toEqual({ 'seo.title': ['Required'], 'links.0.label': ['Required'], videoUrl: ['Required'] });
	});

	it('judges conditions', () => {
		expect(conditionMet(undefined, {})).toBe(true);
		expect(conditionMet({ field: 'a', equals: 1 }, { a: 1 })).toBe(true);
		expect(conditionMet({ field: 'a', in: ['x', 'y'] }, { a: 'y' })).toBe(true);
		expect(conditionMet({ field: 'a' }, { a: '' })).toBe(false);
		expect(conditionMet({ field: 'a' }, { a: [] })).toBe(false);
		expect(conditionMet({ field: 'a' }, { a: 'x' })).toBe(true);
	});

	it('gives rows ids at any depth', () => {
		const fields = [
			{
				name: 'sections',
				type: 'array' as const,
				fields: [{ name: 'items', type: 'array' as const, fields: [{ name: 'x', type: 'text' as const }] }],
			},
		];
		const doc = { sections: [{ id: 'keep', items: [{ x: 'a' }] }] };
		fillRowIds(fields, doc);
		expect(doc.sections[0].id).toBe('keep');
		expect((doc.sections[0].items[0] as { id?: string }).id).toMatch(/^[a-z0-9]{8}$/);
	});

	it('checks nested fields in the config', () => {
		const bad = (fields: Collection['fields']) => () => defineConfig({ collections: [{ slug: 'a', fields }] });
		expect(bad([{ name: 'g', type: 'group', fields: [] }])).toThrow(/has no fields/);
		expect(bad([{ name: 'g', type: 'group', fields: [{ name: 'x', type: 'text', unique: true }] }])).toThrow(
			/can't be unique/,
		);
		expect(bad([{ name: 'l', type: 'array', fields: [{ name: 'id', type: 'text' }] }])).toThrow(/reserved/);
		expect(bad([{ name: 'x', type: 'text', condition: { field: 'nope' } }])).toThrow(/isn't a field next to it/);
		expect(bad([{ name: 'g', type: 'group', fields: [{ name: 'r', type: 'relation', to: 'nope' }] }])).toThrow(
			/unknown collection "nope"/,
		);
	});

	it('runs custom validators inside groups and arrays', async () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				{
					name: 'rows',
					type: 'array',
					fields: [{ name: 'n', type: 'number', validate: (value) => (Number(value) > 0 ? true : 'Must be positive') }],
				},
			],
		};
		expect(await validateCustom(c, { rows: [{ n: 1 }, { n: -1 }] })).toEqual({ 'rows.1.n': ['Must be positive'] });
	});
});

describe('rich text', () => {
	const c: Collection = { slug: 'c', fields: [{ name: 'body', type: 'richText', required: true }] };
	const doc = (...content: unknown[]) => ({ type: 'doc', content });
	const p = (...content: unknown[]) => ({ type: 'paragraph', content });
	const text = (t: string, marks?: unknown[]) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });

	it('keeps known parts and drops unknown attributes', () => {
		const result = validate(c, {
			body: doc(
				{ type: 'heading', attrs: { level: 2, textAlign: 'left' }, content: [text('Title')] },
				p(
					text('Read '),
					text('this', [
						{ type: 'link', attrs: { href: 'https://example.com', target: '_blank', class: 'x' } },
						{ type: 'bold' },
					]),
				),
			),
		});
		expect(result).toEqual({
			ok: true,
			data: {
				body: doc(
					{ type: 'heading', attrs: { level: 2 }, content: [text('Title')] },
					p(text('Read '), text('this', [{ type: 'link', attrs: { href: 'https://example.com' } }, { type: 'bold' }])),
				),
			},
		});
	});

	it('refuses what it does not know or trust', () => {
		const problem = (body: unknown) => {
			const result = validate(c, { body });
			return result.ok ? undefined : result.issues.body?.[0];
		};
		expect(problem('<p>html</p>')).toBe('Every part of the text needs a type');
		expect(problem(doc({ type: 'iframe' }))).toBe('Unknown element "iframe"');
		expect(problem(doc(p(text('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]))))).toMatch(
			/A link must go to/,
		);
		expect(problem(doc({ type: 'heading', attrs: { level: 1 }, content: [text('x')] }))).toMatch(
			/Headings must be level/,
		);
		expect(problem(doc(p()))).toBe('Required');
		expect(problem(doc({ type: 'horizontalRule' }))).toBeUndefined();
	});

	it('refuses a link that a browser reads as another site, and keeps ordinary ones', () => {
		const link = (href: string) => doc(p(text('x', [{ type: 'link', attrs: { href } }])));
		for (const href of [
			'//evil.example/x',
			'/\\evil.example',
			'/\t/evil.example',
			'/\n\\evil.example',
			' //evil.example',
		]) {
			expect(validate(c, { body: link(href) }).ok, href).toBe(false);
		}
		for (const href of ['/', '/a//b', '/my page', 'https://example.com', 'http://example.com', '#a', '?q=1']) {
			expect(validate(c, { body: link(href) }).ok, href).toBe(true);
		}
		// such a link that was saved before must not blank the whole text where it is shown
		expect(renderRichText(link('//example.com/x'))).toBe('<p><a href="//example.com/x">x</a></p>');
		expect(richTextToText(link('//example.com/x'))).toBe('x');
	});

	it('renders escaped HTML', () => {
		const body = doc(
			{ type: 'heading', attrs: { level: 3 }, content: [text('<b>Hi</b> & bye')] },
			p(
				text('Go '),
				text('here', [{ type: 'bold' }, { type: 'link', attrs: { href: '/a?b="c"' } }]),
				{ type: 'hardBreak' },
				text('x', [{ type: 'code' }]),
			),
			{ type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(text('three'))] }] },
			{ type: 'codeBlock', attrs: { language: 'ts' }, content: [text('let a = 1 < 2;')] },
			{ type: 'horizontalRule' },
		);
		expect(renderRichText(body)).toBe(
			'<h3>&lt;b&gt;Hi&lt;/b&gt; &amp; bye</h3>' +
				'<p>Go <a href="/a?b=&quot;c&quot;"><strong>here</strong></a><br><code>x</code></p>' +
				'<ol start="3"><li><p>three</p></li></ol>' +
				'<pre><code class="language-ts">let a = 1 &lt; 2;</code></pre>' +
				'<hr>',
		);
		expect(renderRichText({ type: 'doc', content: [{ type: 'script' }] })).toBe('');
		expect(richTextToText(body)).toBe('<b>Hi</b> & bye\nGo here\nx\nthree\nlet a = 1 < 2;');
	});

	it('keeps an image of the media library, with alt text, and nothing from elsewhere', () => {
		const image = (attrs: unknown) => doc({ type: 'image', attrs });
		const good = { media: 'm-1', src: '/uploads/m-1/sea%20view.png', alt: ' The sea ', width: 800, height: 600 };
		expect(validate(c, { body: image({ ...good, onerror: 'x', title: 't', class: 'big' }) })).toEqual({
			ok: true,
			data: { body: image({ ...good, alt: 'The sea' }) },
		});
		// an image alone is something to show, and a size that isn't whole is left out
		expect(validate(c, { body: image({ ...good, width: 0.5, height: '600' }) })).toEqual({
			ok: true,
			data: { body: image({ media: 'm-1', src: good.src, alt: 'The sea' }) },
		});
		const problem = (attrs: unknown) => {
			const result = validate(c, { body: image(attrs) });
			return result.ok ? undefined : result.issues.body?.[0];
		};
		for (const src of [
			'https://evil.example/x.png',
			'//evil.example/uploads/m-1/x.png',
			'/uploads/m-2/x.png',
			'/uploads/m-1/x.png?expires=1&sig=a',
			'/uploads/m-1/../../api/x',
			'/uploads/m-1/x.png" onerror="alert(1)',
			'data:image/png;base64,AAAA',
			'javascript:alert(1)',
			undefined,
		]) {
			expect(problem({ ...good, src }), String(src)).toBe('An image must be a file of the media library');
		}
		expect(problem({ ...good, media: '__proto__' })).toBe('An image must be a file of the media library');
		expect(problem(undefined)).toBe('An image must be a file of the media library');
		expect(problem({ ...good, alt: '  ' })).toBe('An image needs alt text');
		expect(problem({ ...good, alt: undefined })).toBe('An image needs alt text');
		expect(problem({ ...good, alt: 'a'.repeat(501) })).toBe('Alt text is at most 500 characters');
	});

	it('renders images and links to files, at the address of the server when one is given', () => {
		const body = doc(
			{
				type: 'image',
				attrs: { media: 'm-1', src: '/uploads/m-1/sea.png', alt: 'The "sea" <3', width: 800, height: 600 },
			},
			{ type: 'image', attrs: { media: 'm-2', src: '/uploads/m-2/hill.png', alt: 'A hill' } },
			p(
				text('the report', [{ type: 'link', attrs: { href: '/uploads/m-3/report.pdf' } }]),
				text(' and '),
				text('a page', [{ type: 'link', attrs: { href: '/about' } }]),
			),
		);
		expect(renderRichText(body)).toBe(
			'<img src="/uploads/m-1/sea.png" alt="The &quot;sea&quot; &lt;3" width="800" height="600" loading="lazy">' +
				'<img src="/uploads/m-2/hill.png" alt="A hill" loading="lazy">' +
				'<p><a href="/uploads/m-3/report.pdf">the report</a> and <a href="/about">a page</a></p>',
		);
		expect(renderRichText(body, { uploads: 'https://cms.example.com/' })).toBe(
			'<img src="https://cms.example.com/uploads/m-1/sea.png" alt="The &quot;sea&quot; &lt;3" width="800" height="600" loading="lazy">' +
				'<img src="https://cms.example.com/uploads/m-2/hill.png" alt="A hill" loading="lazy">' +
				'<p><a href="https://cms.example.com/uploads/m-3/report.pdf">the report</a> and <a href="/about">a page</a></p>',
		);
		expect(richTextToText(body)).toBe('the report and a page');
		expect(richTextFiles(body)).toEqual({
			images: [
				{ media: 'm-1', src: '/uploads/m-1/sea.png', alt: 'The "sea" <3', width: 800, height: 600 },
				{ media: 'm-2', src: '/uploads/m-2/hill.png', alt: 'A hill' },
			],
			ids: ['m-1', 'm-2', 'm-3'],
		});
		for (const none of [
			null,
			'text',
			3,
			[],
			{ type: 'doc', content: 'x' },
			{ type: 'image', attrs: { media: 'constructor' } },
		])
			expect(richTextFiles(none)).toEqual({ images: [], ids: [] });
	});
});

describe('blocks', () => {
	const page: Collection = {
		slug: 'pages',
		fields: [
			{
				name: 'content',
				type: 'blocks',
				blocks: [
					{
						slug: 'hero',
						fields: [
							{ name: 'heading', type: 'text', required: true },
							{ name: 'sub', type: 'text' },
						],
					},
					{
						slug: 'quote',
						fields: [
							{ name: 'text', type: 'textarea', required: true },
							{ name: 'cite', type: 'text', validate: (value) => (value === 'anon' ? 'Name a person' : true) },
						],
					},
					{ slug: 'divider', fields: [] },
				],
			},
		],
	};
	const issues = (doc: unknown) => {
		const result = validate(page, doc);
		return result.ok ? {} : result.issues;
	};

	it('validates each block against its own type', () => {
		expect(
			validate(page, {
				content: [
					{ id: 'a', blockType: 'hero', heading: 'Hi' },
					{ blockType: 'divider' },
					{ blockType: 'quote', text: 'q' },
				],
			}),
		).toEqual({
			ok: true,
			data: {
				content: [
					{ id: 'a', blockType: 'hero', heading: 'Hi' },
					{ blockType: 'divider' },
					{ blockType: 'quote', text: 'q' },
				],
			},
		});
		expect(
			issues({
				content: [
					{ blockType: 'hero', heading: '' },
					{ blockType: 'nope' },
					{ blockType: 'quote', text: 'x', heading: 'not a quote field' },
					{ heading: 'no type' },
				],
			}),
		).toEqual({
			'content.0.heading': ['Required'],
			'content.1.blockType': ['Must be one of these blocks: hero, quote, divider'],
			'content.2.heading': ['Unknown field'],
			'content.3.blockType': ['Required'],
		});
	});

	it('runs custom validators and gives ids inside blocks', async () => {
		const doc = {
			content: [
				{ blockType: 'hero', heading: 'a' },
				{ blockType: 'quote', text: 'q', cite: 'anon' },
			],
		};
		expect(await validateCustom(page, doc)).toEqual({ 'content.1.cite': ['Name a person'] });
		fillRowIds(page.fields, doc);
		expect((doc.content[0] as { id?: string }).id).toMatch(/^[a-z0-9]{8}$/);
	});

	it('checks block types in the config', () => {
		const bad = (blocks: unknown[]) => () =>
			defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'b', type: 'blocks', blocks } as never] }] });
		expect(bad([])).toThrow(/has no block types/);
		expect(bad([{ slug: 'Hero', fields: [] }])).toThrow(/slug must match/);
		expect(
			bad([
				{ slug: 'x', fields: [] },
				{ slug: 'x', fields: [] },
			]),
		).toThrow(/defined twice/);
		expect(bad([{ slug: 'x', fields: [{ name: 'blockType', type: 'text' }] }])).toThrow(/reserved/);
		expect(bad([{ slug: 'x', fields: [{ name: 'r', type: 'relation', to: 'nope' }] }])).toThrow(/unknown collection/);
	});
});

describe('localization', () => {
	const localization = { locales: ['en', 'bg', 'ar'] };
	const page = (fields: Field[]): Collection => ({ slug: 'pages', useAsTitle: 'title', fields });
	const title: Field = { name: 'title', type: 'text', required: true, localized: true };
	const withLocales = { locales: { locales: ['en', 'bg', 'ar'], defaultLocale: 'en' } };

	it('checks the localization settings', () => {
		const make = (l: object) => () => defineConfig({ collections: [], localization: l as never });
		expect(make({ locales: [] })).toThrow('at least one');
		expect(make({ locales: ['EN'] })).toThrow('must match');
		expect(make({ locales: ['en', 'en'] })).toThrow('twice');
		expect(make({ locales: ['en'], defaultLocale: 'bg' })).toThrow('not one of the locales');
		expect(make({ locales: ['en', 'pt-BR'] })).not.toThrow();
	});

	it('finds the default locale', () => {
		expect(localeInfo({})).toBeNull();
		expect(localeInfo({ localization })).toEqual({ locales: ['en', 'bg', 'ar'], defaultLocale: 'en' });
		expect(localeInfo({ localization: { ...localization, defaultLocale: 'bg' } })?.defaultLocale).toBe('bg');
	});

	it('refuses localized fields it cannot store', () => {
		const make =
			(fields: Field[], config: object = { localization }) =>
			() =>
				defineConfig({ collections: [page(fields)], ...config });
		expect(make([title], {})).toThrow('has no localization');
		expect(make([{ name: 'seo', type: 'group', fields: [{ name: 'a', type: 'text', localized: true }] }])).toThrow(
			'only at the top level',
		);
		expect(make([title, { name: 'slug', type: 'slug', from: 'title' }])).toThrow('both be localized');
		expect(
			make([
				{ name: 'title', type: 'text' },
				{ name: 'slug', type: 'slug', from: 'title', localized: true },
			]),
		).toThrow('both be localized');
		expect(make([title, { name: 'slug', type: 'slug', from: 'title', localized: true }])).not.toThrow();
		expect(make([title, { name: 'note', type: 'text', condition: { field: 'title' } }])).toThrow('is localized');
		expect(() => defineConfig({ collections: [{ slug: 'locales', fields: [] }] })).toThrow('reserved');
	});

	it('wants a value in the default locale only', () => {
		const posts = page([title]);
		expect(validate(posts, { title: { en: 'Hello' } }, withLocales)).toMatchObject({ ok: true });
		expect(validate(posts, { title: { en: 'Hello', bg: 'Здравей', ar: null } }, withLocales)).toMatchObject({
			ok: true,
		});
		expect(validate(posts, { title: { bg: 'Здравей' } }, withLocales)).toEqual({
			ok: false,
			issues: { 'title.en': ['Required'] },
		});
		expect(validate(posts, { title: { en: '' } }, withLocales)).toMatchObject({ ok: false });
		expect(validate(posts, {}, withLocales)).toEqual({ ok: false, issues: { title: ['Required'] } });
	});

	it('rejects unknown locales and checks each locale as the field type', () => {
		const posts = page([title]);
		expect(validate(posts, { title: { en: 'Hi', fr: 'Salut' } }, withLocales)).toMatchObject({
			ok: false,
			issues: { 'title.fr': ['Unknown field'] },
		});
		expect(validate(posts, { title: { en: 'Hi', bg: 5 } }, withLocales)).toMatchObject({
			ok: false,
			issues: { 'title.bg': ['Must be text'] },
		});
		// a partial update may leave out the required field
		expect(validate(posts, { title: { bg: 'Здравей' } }, { ...withLocales, partial: true })).toMatchObject({
			ok: true,
		});
	});

	it('judges a conditional required field on the default locale', () => {
		const events = page([
			{ name: 'online', type: 'boolean' },
			{ name: 'url', type: 'text', required: true, localized: true, condition: { field: 'online', equals: true } },
		]);
		expect(validate(events, { online: false }, withLocales)).toMatchObject({ ok: true });
		expect(validate(events, { online: true, url: { en: 'x' } }, withLocales)).toMatchObject({ ok: true });
		// a value in another locale doesn't count
		expect(validate(events, { online: true, url: { bg: 'x' } }, withLocales)).toEqual({
			ok: false,
			issues: { url: ['Required'] },
		});
	});

	it('runs a custom validator once per locale with a value', async () => {
		const seen: unknown[] = [];
		const posts = page([
			{
				name: 'title',
				type: 'text',
				localized: true,
				validate: (value) => {
					seen.push(value);
					return value === 'bad' ? 'No' : undefined;
				},
			},
		]);
		const issues = await validateCustom(posts, { title: { en: 'ok', bg: 'bad', ar: null } });
		expect(seen).toEqual(['ok', 'bad']);
		expect(issues).toEqual({ 'title.bg': ['No'] });
	});

	it('flattens a document to one locale', () => {
		const posts = page([title, { name: 'views', type: 'number' }]);
		const doc = { id: 'a', views: 3, title: { en: 'Hello', bg: 'Здравей', ar: '' } };
		expect(localize(posts, doc, 'bg', 'en')).toEqual({ id: 'a', views: 3, title: 'Здравей' });
		expect(localize(posts, doc, 'ar', 'en')).toMatchObject({ title: 'Hello' });
		expect(localize(posts, doc, 'ar', null)).toMatchObject({ title: null });
		expect(localize(posts, { title: { en: 'Hi' } }, 'bg', 'en')).toEqual({ title: 'Hi' });
		expect(isEmpty('')).toBe(true);
		expect(isEmpty(0)).toBe(false);
	});

	it('knows which languages run right to left', () => {
		expect(textDirection('ar')).toBe('rtl');
		expect(textDirection('ar-EG')).toBe('rtl');
		expect(textDirection('bg')).toBe('ltr');
	});
});

describe('validation of conditional fields, required lists and custom validators (audit 11)', () => {
	const check = (c: Collection, doc: unknown, options?: Parameters<typeof validate>[2]) => {
		const result = validate(c, doc, options);
		return result.ok ? { ok: true as const, data: result.data } : result.issues;
	};
	const online = { name: 'online', type: 'boolean' } as const;
	const whenOnline = { condition: { field: 'online', equals: true } } as const;
	const localeOptions = { locales: { locales: ['en', 'bg'], defaultLocale: 'en' } };

	it('does not default or check a group, array or blocks whose condition is false', () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				online,
				{ name: 'seo', type: 'group', ...whenOnline, fields: [{ name: 'title', type: 'text', required: true }] },
				{ name: 'links', type: 'array', ...whenOnline, minRows: 2, fields: [{ name: 'label', type: 'text' }] },
				{
					name: 'parts',
					type: 'blocks',
					...whenOnline,
					minRows: 1,
					blocks: [{ slug: 'a', fields: [{ name: 'x', type: 'text' }] }],
				},
			],
		};
		expect(check(c, { online: false })).toEqual({ ok: true, data: { online: false } });
		expect(check(c, {})).toEqual({ ok: true, data: {} });
		// an empty one that is sent while the condition is false is left alone too
		expect(check(c, { online: false, seo: {}, links: [], parts: [] })).toMatchObject({ ok: true });
		// once the condition holds, a missing one counts as an empty one
		expect(check(c, { online: true })).toEqual({
			'seo.title': ['Required'],
			links: ['At least 2 rows'],
			parts: ['Required'],
		});
		expect(check(c, { online: true, seo: { title: 't' }, links: [{}, {}], parts: [{ blockType: 'a' }] })).toMatchObject(
			{ ok: true },
		);
	});

	it('does not check minRows of a localized field whose condition is false', () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				online,
				{
					name: 'links',
					type: 'array',
					localized: true,
					...whenOnline,
					minRows: 2,
					fields: [{ name: 'label', type: 'text' }],
				},
			],
		};
		expect(check(c, { online: false, links: { en: [] } }, localeOptions)).toMatchObject({ ok: true });
		expect(check(c, { online: true, links: { en: [] } }, localeOptions)).toEqual({ 'links.en': ['At least 2 rows'] });
	});

	it('says Required for a null group or row, and Unknown field only for an unknown key', () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				{ name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text' }] },
				{ name: 'links', type: 'array', fields: [{ name: 'label', type: 'text' }] },
			],
		};
		expect(check(c, { seo: null })).toEqual({ seo: ['Required'] });
		expect(check(c, { links: [null] })).toEqual({ 'links.0': ['Required'] });
		expect(check(c, null)).toEqual({ '': ['Required'] });
		expect(check(c, { seo: 5 })).toEqual({ seo: ['Must be an object'] });
		expect(check(c, { seo: { other: 1 } })).toEqual({ 'seo.other': ['Unknown field'] });
	});

	it('refuses an empty list for a required many relation or upload', () => {
		const c: Collection = {
			slug: 'c',
			fields: [
				{ name: 'tags', type: 'relation', to: 'tags', many: true, required: true },
				{ name: 'files', type: 'upload', many: true, required: true },
				{ name: 'extra', type: 'relation', to: 'tags', many: true },
			],
		};
		expect(check(c, { tags: [], files: [] })).toEqual({ tags: ['Required'], files: ['Required'] });
		expect(check(c, { tags: ['a'], files: ['m'], extra: [] })).toMatchObject({ ok: true });
		expect(check(c, { tags: [], files: ['m'] }, { partial: true })).toEqual({ tags: ['Required'] });
		expect(check(c, { files: ['m'] }, { partial: true })).toMatchObject({ ok: true });
	});

	it('does not run custom validators of a field whose condition is false, or of what is inside it', async () => {
		const seen: string[] = [];
		const no = (name: string) => (value: unknown) => {
			seen.push(name);
			return value === 'bad' ? `${name} is bad` : undefined;
		};
		const c: Collection = {
			slug: 'c',
			fields: [
				online,
				{ name: 'note', type: 'text', ...whenOnline, validate: no('note') },
				{ name: 'seo', type: 'group', ...whenOnline, fields: [{ name: 'title', type: 'text', validate: no('title') }] },
				{
					name: 'rows',
					type: 'array',
					fields: [
						{ name: 'kind', type: 'text' },
						{ name: 'cite', type: 'text', condition: { field: 'kind', equals: 'quote' }, validate: no('cite') },
					],
				},
			],
		};
		const doc = {
			online: false,
			note: 'bad',
			seo: { title: 'bad' },
			rows: [
				{ kind: 'x', cite: 'bad' },
				{ kind: 'quote', cite: 'bad' },
			],
		};
		expect(await validateCustom(c, doc)).toEqual({ 'rows.1.cite': ['cite is bad'] });
		expect(seen).toEqual(['cite']);
		expect(await validateCustom(c, { ...doc, online: true })).toEqual({
			note: ['note is bad'],
			'seo.title': ['title is bad'],
			'rows.1.cite': ['cite is bad'],
		});
	});

	it('runs custom validators inside a localized group, array or blocks, per locale', async () => {
		const positive = {
			name: 'n',
			type: 'number',
			validate: (value: unknown) => (Number(value) > 0 ? true : 'Must be positive'),
		} as const;
		const c: Collection = {
			slug: 'c',
			fields: [
				{ name: 'seo', type: 'group', localized: true, fields: [positive] },
				{ name: 'rows', type: 'array', localized: true, fields: [positive] },
				{ name: 'parts', type: 'blocks', localized: true, blocks: [{ slug: 'a', fields: [positive] }] },
			],
		};
		const issues = await validateCustom(c, {
			seo: { en: { n: 1 }, bg: { n: -1 } },
			rows: { en: [{ n: 1 }, { n: -1 }], bg: null },
			parts: { en: [{ blockType: 'a', n: -2 }] },
		});
		expect(issues).toEqual({
			'seo.bg.n': ['Must be positive'],
			'rows.en.1.n': ['Must be positive'],
			'parts.en.0.n': ['Must be positive'],
		});
	});
});

describe('sites', () => {
	const posts: Collection = { slug: 'posts', fields: [{ name: 'title', type: 'text' }] };
	const make = (config: object) => () => defineConfig({ collections: [posts], ...config });

	it('checks the sites', () => {
		expect(make({ sites: [] })).toThrow('at least one');
		expect(make({ sites: [{ name: 'Shop' }] })).toThrow('must match');
		expect(make({ sites: [{ name: 'a' }, { name: 'a' }] })).toThrow('twice');
		expect(make({ sites: [{ name: 'a', domains: ['A.example.com'] }] })).toThrow('lowercase host name');
		expect(make({ sites: [{ name: 'a', domains: ['a.example.com:8080'] }] })).toThrow('without a port');
		expect(
			make({
				sites: [
					{ name: 'a', domains: ['x.com'] },
					{ name: 'b', domains: ['x.com'] },
				],
			}),
		).toThrow('more than one site');
		expect(
			make({
				sites: [
					{ name: 'a', domains: ['x.com'] },
					{ name: 'b', domains: ['y.com'] },
				],
			}),
		).not.toThrow();
	});

	it('checks the languages of a site', () => {
		const localization = { locales: ['en', 'bg', 'ar'] };
		expect(make({ sites: [{ name: 'a', locales: ['en'] }] })).toThrow('need localization');
		expect(make({ localization, sites: [{ name: 'a', locales: ['en', 'fr'] }] })).toThrow('not one of');
		expect(make({ localization, sites: [{ name: 'a', locales: ['bg'] }] })).toThrow('include the default locale "en"');
		expect(make({ localization, sites: [{ name: 'a', locales: ['en', 'bg'] }, { name: 'b' }] })).not.toThrow();
	});

	it('knows which collections are per site', () => {
		const config = { sites: [{ name: 'a' }, { name: 'b' }] };
		expect(siteInfo({})).toBeNull();
		expect(siteInfo(config)).toEqual({ sites: config.sites, defaultSite: 'a' });
		expect(isPerSite(config, posts)).toBe(true);
		expect(isPerSite(config, { shared: true })).toBe(false);
		expect(isPerSite({}, posts)).toBe(false);
	});

	it('refuses shared without sites, and a shared collection that points to a per-site one', () => {
		expect(() => defineConfig({ collections: [{ ...posts, shared: true }] })).toThrow('shared needs sites');
		const config = {
			sites: [{ name: 'a' }],
			collections: [
				{ slug: 'authors', shared: true, fields: [{ name: 'post', type: 'relation', to: 'posts' }] },
				posts,
			],
		};
		expect(() => defineConfig(config as never)).toThrow('per site, from a shared collection');
		// the other way round is fine
		const ok = {
			sites: [{ name: 'a' }],
			collections: [
				{ slug: 'authors', shared: true, fields: [{ name: 'name', type: 'text' }] },
				{ slug: 'posts', fields: [{ name: 'author', type: 'relation', to: 'authors' }] },
			],
		};
		expect(() => defineConfig(ok as never)).not.toThrow();
	});

	it('limits a role to known sites, and reserves the slug', () => {
		const roles = (sites: string[]) => ({ sites: [{ name: 'a' }], roles: { shop: { collections: {}, sites } } });
		expect(make(roles(['b']))).toThrow('unknown site "b"');
		expect(make(roles(['a']))).not.toThrow();
		expect(() => defineConfig({ collections: [{ slug: 'sites', fields: [] }] })).toThrow('reserved');
	});
});

describe('hooks and endpoints in the config', () => {
	const fields = [{ name: 'title', type: 'text' as const }];
	const handler = () => {};
	const withHooks = (hooks: object) => ({ collections: [{ slug: 'posts', fields, hooks }] });
	const withEndpoint = (endpoint: object) => ({
		collections: [{ slug: 'posts', fields }],
		endpoints: [{ method: 'GET', path: '/stats', handler, ...endpoint }],
	});

	it('fills in the defaults and names', () => {
		const config = defineConfig(
			withHooks({ beforeChange: [handler, { name: 'mine', priority: 1, timeout: 10, onError: 'continue', handler }] }),
		);
		expect(
			listHooks(config).map(({ name, priority, timeout, onError }) => ({ name, priority, timeout, onError })),
		).toEqual([
			{ name: 'posts.beforeChange[0]', priority: 100, timeout: 5000, onError: 'abort' },
			{ name: 'mine', priority: 1, timeout: 10, onError: 'continue' },
		]);
	});

	it('refuses hooks it can’t run', () => {
		const bad: [object, RegExp][] = [
			[{ beforeDelete: [handler] }, /unknown hook/],
			[{ beforeChange: handler }, /must be a list/],
			[{ beforeChange: [{}] }, /handler/],
			[{ beforeChange: [{ handler, priority: 'high' }] }, /priority/],
			[{ beforeChange: [{ handler, timeout: 0 }] }, /timeout/],
			[{ beforeChange: [{ handler, onError: 'ignore' }] }, /onError/],
			[{ beforeChange: [{ name: 'a', handler }], afterChange: [{ name: 'a', handler }] }, /used twice/],
		];
		for (const [hooks, message] of bad) expect(() => defineConfig(withHooks(hooks)), String(message)).toThrow(message);
	});

	it('refuses endpoints in the way of the API', () => {
		expect(() => defineConfig(withEndpoint({ path: '/stats/:id' }) as never)).not.toThrow();
		for (const path of ['stats', '/posts/stats', '/auth', '/:id', '/Stats']) {
			expect(() => defineConfig(withEndpoint({ path }) as never), path).toThrow(/endpoint/);
		}
		expect(() => defineConfig(withEndpoint({ method: 'HEAD' }) as never)).toThrow(/method/);
		expect(() => defineConfig(withEndpoint({ access: 'everyone' }) as never)).toThrow(/access/);
	});
});

describe('modules in the config', () => {
	const collections = [
		{ slug: 'posts', fields: [] },
		{ slug: 'pages', fields: [] },
	];
	const handler = () => {};
	const withModule = (module: object) => ({ collections, modules: [{ name: 'search', ...module }] }) as never;

	it('adds their hooks after the collections’ own, for the collections they name', () => {
		const config = defineConfig(withModule({ hooks: { afterChange: [handler] } }));
		expect(listHooks(config)).toMatchObject([
			{ name: 'search.afterChange[0]', module: 'search', collections: ['posts', 'pages'] },
		]);
		const named = defineConfig(withModule({ collections: ['pages'], hooks: { afterChange: [handler] } }));
		expect(listHooks(named)[0].collections).toEqual(['pages']);
	});

	it('refuses what it can’t hold to', () => {
		const bad: [object, RegExp][] = [
			[{ name: 'Search' }, /must match/],
			[{ name: 'posts' }, /used twice/],
			[{ permissions: ['everything'] }, /unknown permission/],
			[{ permissions: ['network'] }, /go together/],
			[{ allowedHosts: ['example.com'] }, /go together/],
			[{ permissions: ['network'], allowedHosts: ['https://example.com'] }, /not a host/],
			[{ collections: ['nope'] }, /no collection/],
			[{ hooks: { onChange: [] } }, /unknown hook/],
			[{ endpoints: [{ method: 'GET', path: '/posts/x', handler }] }, /endpoint/],
		];
		for (const [module, message] of bad)
			expect(() => defineConfig(withModule(module)), String(message)).toThrow(message);
	});
});

describe('seoFields', () => {
	it('is a group that validates like any other', () => {
		const config = defineConfig({
			collections: [{ slug: 'pages', fields: [seoFields(), seoFields({ name: 'social' })] }],
		});
		const [pages] = config.collections;
		expect(pages.fields.map((f) => f.name)).toEqual(['seo', 'social']);
		expect(validate(pages, { seo: { title: 'T', canonical: 'https://example.com/', noindex: true } }).ok).toBe(true);
		expect(validate(pages, { seo: { canonical: 'nope' } }).ok).toBe(false);
	});
});

describe('fromSchema', () => {
	const file = {
		collections: [
			{
				slug: 'pages',
				useAsTitle: 'title',
				tree: true,
				access: { read: 'public' },
				fields: [
					{ name: 'title', type: 'text' },
					{ name: 'slug', type: 'slug' },
				],
			},
		],
	};

	it('adds the code to the collections and leaves the file as it was', () => {
		const validate = () => undefined;
		const hooks = { afterDelete: [] };
		const create = () => false;
		const [pages] = defineConfig({
			collections: fromSchema(file, { pages: { hooks, access: { create }, fields: { title: { validate } } } }),
		}).collections;
		expect(pages.hooks).toBe(hooks);
		expect(pages.access).toEqual({ read: 'public', create });
		expect(pages.fields[0].validate).toBe(validate);
		expect(pages.fields.map((f) => f.name)).toEqual(['title', 'slug', 'parent']);
		expect(file.collections[0].fields.map((f) => f.name)).toEqual(['title', 'slug']);
	});

	it('refuses code for what is not there, and code in the file', () => {
		expect(() => fromSchema(file, { posts: {} })).toThrow(/no collection "posts"/);
		expect(() => fromSchema(file, { pages: { fields: { body: {} } } })).toThrow(/no field "body"/);
		const withCode = (extra: object) => ({ collections: [{ slug: 'a', fields: [], ...extra }] });
		expect(() => fromSchema(withCode({ hooks: {} }))).toThrow(/"hooks" is code/);
		expect(() => fromSchema(withCode({ access: { create: true } }))).toThrow(/only `access.read/);
		const nested = { name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text', validate: 'x' }] };
		expect(() => fromSchema(withCode({ fields: [nested] }))).toThrow(/"validate" is code/);
		expect(() => fromSchema({} as never)).toThrow(/must be a list/);
	});
});

describe('forms', () => {
	const fields: Field[] = [
		{ name: 'email', type: 'email' },
		{ name: 'message', type: 'textarea' },
	];
	const email = { from: 'site@example.com', smtp: { host: 'localhost' } };
	const define = (form: object, extra: object = { email }) =>
		defineConfig({ collections: [], forms: [{ slug: 'contact', fields, ...form } as never], ...extra });

	it('accepts a full form', () => {
		const form = {
			notify: { to: ['a@example.com'] },
			autoReply: { field: 'email', subject: 'Thanks', text: 'We got it.' },
			retentionDays: 30,
			captcha: { provider: 'turnstile', secret: 's' },
			rateLimit: { max: 3, minutes: 1 },
			redirect: 'https://example.com/thanks',
			hooks: { beforeSubmit: [() => undefined] },
		};
		expect(() => define(form)).not.toThrow();
	});

	it('refuses what it cannot do', () => {
		expect(() => define({ slug: 'Bad slug' })).toThrow(/slug must match/);
		expect(() => define({ fields: [] })).toThrow(/no fields/);
		expect(() => define({ fields: [{ name: 'file', type: 'upload' }] })).toThrow(/upload field/);
		expect(() =>
			define({ fields: [{ name: 'x', type: 'group', fields: [{ name: 'to', type: 'relation', to: 'a' }] }] }),
		).toThrow(/relation field/);
		expect(() => define({ fields: [{ name: 'a', type: 'text', unique: true }] })).toThrow(/unique/);
		expect(() => define({ notify: { to: ['a@example.com'] } }, {})).toThrow(/need email/);
		expect(() => define({ notify: { to: ['nope'] } })).toThrow(/notify.to/);
		expect(() => define({ autoReply: { field: 'message', subject: 's', text: 't' } })).toThrow(/email field/);
		expect(() => define({ retentionDays: 0 })).toThrow(/retentionDays/);
		expect(() => define({ retentionDays: 5, store: false })).toThrow(/store: false/);
		expect(() => define({ rateLimit: { max: 0, minutes: 1 } })).toThrow(/rateLimit/);
		expect(() => define({ captcha: { provider: 'other', secret: 's' } })).toThrow(/captcha/);
		expect(() => define({ redirect: 'javascript:alert(1)' })).toThrow(/redirect/);
		expect(() => define({ hooks: { beforeChange: [] } })).toThrow(/unknown hook/);
		expect(() => define({}, { email: { from: 'x', smtp: { host: 'h' } } })).toThrow(/email.from/);
		expect(() =>
			defineConfig({
				collections: [],
				forms: [
					{ slug: 'a', fields },
					{ slug: 'a', fields },
				],
			}),
		).toThrow(/twice/);
	});
});

describe('automations', () => {
	const config: Config = {
		email: { from: 'site@example.com', smtp: { host: 'localhost' } },
		automationTargets: { hosts: ['*.example.com'], emails: ['boss@example.com', '*@example.org'] },
		forms: [{ slug: 'contact', fields: [{ name: 'email', type: 'email' }] }],
		collections: [
			{
				slug: 'posts',
				workflow: { stages: [{ name: 'draft' }, { name: 'review' }] },
				fields: [
					{ name: 'title', type: 'text' },
					{ name: 'price', type: 'number' },
				],
			},
		],
	};
	const base = {
		name: 'n',
		as: 'editor',
		on: { event: 'stage.changed', collection: 'posts' },
		do: [{ publish: true }],
	};
	const issues = (change: object) => checkAutomation({ ...base, ...change }, config).join('; ');

	it('accepts what can run', () => {
		expect(
			issues({
				if: { stage: { eq: 'review' }, price: { gt: 1 } },
				changed: ['price'],
				roles: ['author'],
				do: [
					{ email: { to: ['role:admin', 'boss@example.com', 'a@example.org'], subject: 's', text: 't' } },
					{ webhook: { url: 'https://hooks.example.com/x' } },
					{ set: { title: 'x' } },
					{ stage: 'review' },
					{ create: { collection: 'posts', data: { title: 'x' } } },
				],
			}),
		).toBe('');
		expect(() => defineConfig({ ...config, automations: [base as never] })).not.toThrow();
		expect(() => defineConfig({ ...config, automations: [base as never, base as never] })).toThrow(/twice/);
	});

	it('says what cannot', () => {
		expect(issues({ as: 'nobody' })).toMatch(/must name a role/);
		expect(issues({ on: { event: 'nope' } })).toMatch(/on.event/);
		expect(issues({ on: { event: 'entry.updated', collection: 'x' } })).toMatch(/on.collection/);
		expect(issues({ on: { event: 'schedule', every: 'hour', at: '10:00' } })).toMatch(/on.at/);
		expect(issues({ if: { nope: { eq: 1 } } })).toMatch(/no field "nope"/);
		expect(issues({ if: { price: { eq: '1' } } })).toMatch(/wrong type/);
		expect(issues({ if: { title: { gt: 'a' } } })).toMatch(/use eq/);
		expect(issues({ on: { event: 'entry.created', collection: 'posts' }, changed: ['title'] })).toMatch(
			/changed works/,
		);
		expect(issues({ do: [] })).toMatch(/at least one/);
		expect(issues({ do: [{ publish: true, unpublish: true }] })).toMatch(/one action/);
		expect(issues({ do: [{ email: { to: 'x@evil.com', subject: 's', text: 't' } }] })).toMatch(
			/automationTargets.emails/,
		);
		expect(issues({ do: [{ webhook: { url: 'https://evil.com/' } }] })).toMatch(/automationTargets.hosts/);
		expect(issues({ do: [{ webhook: { url: 'https://{{entry.title}}.example.com/' } }] })).toMatch(
			/automationTargets.hosts/,
		);
		expect(issues({ on: { event: 'form.submitted', form: 'contact' } })).toMatch(/needs an entry/);
		expect(issues({ do: [{ stage: 'nope' }] })).toMatch(/stage of the collection/);
	});
});

describe('admin theme', () => {
	it('picks readable text and writes the variables of both modes', () => {
		expect([textOn('#ffffff'), textOn('#ffd400'), textOn('#1a237e')]).toEqual(['#000000', '#000000', '#ffffff']);
		expect(themeCss()).toBe('');
		expect(themeCss({ brandColor: '#1a237e', cssVariables: { dark: { '--ring': 'red' } } })).toBe(
			'html:root{--primary:#1a237e;--primary-foreground:#ffffff;--ring:#1a237e;}html.dark:root{--primary:#1a237e;--primary-foreground:#ffffff;--ring:red;}',
		);
	});

	it('refuses what could end the style', () => {
		const check = (admin: object) => () => defineConfig({ collections: [], admin });
		expect(check({ brandColor: 'red' })).toThrow(/brandColor/);
		expect(check({ cssVariables: { light: { color: 'red' } } })).toThrow(/CSS variable/);
		expect(check({ cssVariables: { light: { '--x': 'a}</style>' } } })).toThrow(/can't have/);
		expect(check({ brandColor: '#abcdef', cssVariables: { light: { '--radius': '0' } } })).not.toThrow();
	});
});

describe('trustProxy', () => {
	const check = (trustProxy: unknown) => () => defineConfig({ collections: [], trustProxy: trustProxy as never });

	it('accepts booleans and positive integers, and refuses anything else', () => {
		expect(check(undefined)).not.toThrow();
		expect(check(false)).not.toThrow();
		expect(check(true)).not.toThrow();
		expect(check(1)).not.toThrow();
		expect(check(2)).not.toThrow();
		for (const bad of [0, -1, 1.5, NaN, 'true', {}]) {
			expect(check(bad), String(bad)).toThrow(/trustProxy/);
		}
	});
});

describe('issue details', () => {
	const collection = (fields: Field[]): Collection => ({ slug: 'things', fields }) as Collection;
	/** The code and parameters of the first issue of a path. */
	const detail = (c: Collection, input: unknown, path: string, options?: Parameters<typeof validate>[2]) => {
		const result = validate(c, input, options);
		if (result.ok) throw new Error('expected issues');
		return detailsOf(result.issues)?.[path]?.[0];
	};

	it('gives every message its code and parameters', () => {
		const c = collection([
			{ name: 'title', type: 'text', required: true, maxLength: 5 },
			{ name: 'body', type: 'textarea' },
			{ name: 'views', type: 'number', min: 1, max: 9 },
			{ name: 'on', type: 'boolean' },
			{ name: 'day', type: 'date' },
			{ name: 'at', type: 'datetime' },
			{
				name: 'kind',
				type: 'select',
				options: [
					{ value: 'a', label: 'A' },
					{ value: 'b', label: 'B' },
				],
			},
			{ name: 'rows', type: 'array', minRows: 2, maxRows: 3, fields: [{ name: 'x', type: 'text' }] },
			{ name: 'blocks', type: 'blocks', minRows: 2, maxRows: 3, blocks: [{ slug: 'hero', fields: [] }] },
			{ name: 'tags', type: 'tags', maxLength: 3, maxTags: 2 },
			{ name: 'slug', type: 'slug' },
			{ name: 'mail', type: 'email' },
			{ name: 'site', type: 'url' },
			{ name: 'hue', type: 'color' },
			{ name: 'author', type: 'relation', to: 'authors' },
			{ name: 'authors', type: 'relation', to: 'authors', many: true },
			{ name: 'image', type: 'upload' },
			{ name: 'images', type: 'upload', many: true },
			{ name: 'embed', type: 'embed' },
			{ name: 'rich', type: 'richText' },
			{ name: 'group', type: 'group', fields: [{ name: 'y', type: 'text' }] },
		] as Field[]);
		const d = (input: Record<string, unknown>, path: string) => detail(c, { title: 'ok', ...input }, path);
		expect(detail(c, {}, 'title')).toEqual({ code: 'required' });
		expect(d({ title: 'too long' }, 'title')).toEqual({ code: 'max_length', max: 5 });
		expect(d({ body: 1 }, 'body')).toEqual({ code: 'not_text' });
		expect(d({ extra: 1 }, 'extra')).toEqual({ code: 'unknown_field' });
		expect(d({ views: 0 }, 'views')).toEqual({ code: 'min_value', min: 1 });
		expect(d({ views: 10 }, 'views')).toEqual({ code: 'max_value', max: 9 });
		expect(d({ views: 'x' }, 'views')).toEqual({ code: 'not_number' });
		expect(d({ on: 'x' }, 'on')).toEqual({ code: 'not_boolean' });
		expect(d({ day: 1 }, 'day')).toEqual({ code: 'not_date' });
		expect(d({ day: 'nope' }, 'day')).toEqual({ code: 'invalid_date' });
		expect(d({ at: 1 }, 'at')).toEqual({ code: 'not_datetime' });
		expect(d({ at: 'nope' }, 'at')).toEqual({ code: 'invalid_datetime' });
		expect(d({ kind: 'z' }, 'kind')).toEqual({ code: 'invalid_option', options: 'a, b' });
		expect(d({ rows: [{}] }, 'rows')).toEqual({ code: 'min_rows', min: 2 });
		expect(d({ rows: [{}, {}, {}, {}] }, 'rows')).toEqual({ code: 'max_rows', max: 3 });
		expect(d({ rows: 'x' }, 'rows')).toEqual({ code: 'not_list' });
		expect(d({ blocks: [{ blockType: 'hero' }] }, 'blocks')).toEqual({ code: 'min_blocks', min: 2 });
		expect(d({ blocks: Array(4).fill({ blockType: 'hero' }) }, 'blocks')).toEqual({ code: 'max_blocks', max: 3 });
		expect(d({ blocks: [{ blockType: 'nope' }, { blockType: 'hero' }] }, 'blocks.0.blockType')).toEqual({
			code: 'invalid_block',
			blocks: 'hero',
		});
		expect(d({ tags: ['abcd'] }, 'tags.0')).toEqual({ code: 'max_length', max: 3 });
		expect(d({ tags: ['a', 'b', 'c'] }, 'tags')).toEqual({ code: 'max_tags', max: 2 });
		expect(d({ tags: 'x' }, 'tags')).toEqual({ code: 'not_tag_list' });
		expect(d({ slug: 'No Good' }, 'slug')).toEqual({ code: 'invalid_slug' });
		expect(d({ mail: 'x' }, 'mail')).toEqual({ code: 'invalid_email' });
		expect(d({ site: 'x' }, 'site')).toEqual({ code: 'invalid_url' });
		expect(d({ hue: 'x' }, 'hue')).toEqual({ code: 'invalid_color' });
		expect(d({ author: 1 }, 'author')).toEqual({ code: 'not_entry_id' });
		expect(d({ authors: 'x' }, 'authors')).toEqual({ code: 'not_entry_ids' });
		expect(d({ image: 1 }, 'image')).toEqual({ code: 'not_media_id' });
		expect(d({ images: 'x' }, 'images')).toEqual({ code: 'not_media_ids' });
		expect(d({ embed: 1 }, 'embed')).toEqual({ code: 'not_embed' });
		expect(d({ rich: { type: 'nope' } }, 'rich')).toMatchObject({ code: 'invalid_rich_text' });
		expect(d({ group: 1 }, 'group')).toEqual({ code: 'not_object' });
	});

	it('keeps required for a condition, a locale and a missing key', () => {
		const c = collection([
			{ name: 'a', type: 'boolean' },
			{ name: 'b', type: 'text', required: true, condition: { field: 'a', equals: true } },
			{ name: 'l', type: 'text', required: true, localized: true },
		] as Field[]);
		const locales = { locales: ['en', 'bg'], defaultLocale: 'en' };
		expect(detail(c, { a: true, l: { en: 'x' } }, 'b', { locales })).toEqual({ code: 'required' });
		expect(detail(c, { l: {} }, 'l.en', { locales })).toEqual({ code: 'required' });
	});

	it('cuts a sent name short in a message, and keeps nothing of it', () => {
		const c = collection([{ name: 'rich', type: 'richText' }] as Field[]);
		const name = 'q'.repeat(5000);
		const marked = { type: 'text', text: 'x', marks: [{ type: name }] };
		for (const rich of [
			{ type: 'doc', content: [{ type: name }] },
			{ type: 'doc', content: [{ type: 'paragraph', content: [marked] }] },
		]) {
			const result = validate(c, { rich });
			const message = result.ok ? '' : result.issues.rich[0];
			expect(message).toMatch(/^Unknown (element|text style) "q{50}…"$/);
			// the code is read from the message itself, so it is there for any such name, listed or not
			expect(issueDetail(message)).toEqual({ code: 'invalid_rich_text', reason: message });
		}
		const unseen = 'Unknown element "never validated"';
		expect(issueDetail(unseen)).toEqual({ code: 'invalid_rich_text', reason: unseen });
	});

	it('leaves a text without a code out, and keeps the messages as they were', () => {
		const result = validate(collection([{ name: 'title', type: 'text', required: true }] as Field[]), {});
		expect(result).toEqual({ ok: false, issues: { title: ['Required'] } });
		expect(detailsOf({ title: ['Not this one'] })).toBeUndefined();
		expect(detailsOf({ title: ['Not this one', 'Required'] })).toEqual({ title: [null, { code: 'required' }] });
		expect(issueDetail('Whatever')).toBeUndefined();
	});
});

describe('a document with keys that exist on every object', () => {
	it('is refused as unknown fields, not thrown on', () => {
		const config = defineConfig({ collections: [{ slug: 'a', fields: [{ name: 'title', type: 'text' }] }] });
		for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			const result = validate(config.collections[0], JSON.parse(`{"${key}":1}`));
			expect(result.ok, key).toBe(false);
			if (!result.ok) {
				expect(Object.hasOwn(result.issues, key), key).toBe(true);
				expect(detailsOf(result.issues)?.[key], key).toBeDefined();
			}
		}
	});
});

describe('a number too large to store', () => {
	it('is refused, rather than saved as null', () => {
		const config = defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'views', type: 'number' }] }] });
		const check = (views: number) => validate(config.collections[0], { views }).ok;
		expect([check(Number.POSITIVE_INFINITY), check(Number.NEGATIVE_INFINITY), check(1e300)]).toEqual([
			false,
			false,
			true,
		]);
	});
});

describe('a required text of nothing but spaces', () => {
	const c: Collection = {
		slug: 'notes',
		fields: [
			{ name: 'title', type: 'text', required: true },
			{ name: 'intro', type: 'textarea', required: true },
			{ name: 'body', type: 'richText', required: true },
			{ name: 'local', type: 'text', required: true, localized: true },
			{ name: 'kind', type: 'boolean' },
			{ name: 'reason', type: 'text', required: true, condition: { field: 'kind', equals: true } },
		],
	};
	const locales = { locales: ['en', 'bg'], defaultLocale: 'en' };
	const text = (value: string) => ({
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
	});
	const blank = ' \t\n\u00a0\u3000';
	const good = { title: 'a', intro: 'b', body: text('c'), local: { en: 'd' } };

	it('is refused like an empty one', () => {
		const result = validate(
			c,
			{ title: blank, intro: blank, body: text(blank), local: { en: blank }, kind: true, reason: blank },
			{ locales },
		);
		expect(result).toMatchObject({
			ok: false,
			issues: {
				title: ['Required'],
				intro: ['Required'],
				body: ['Required'],
				'local.en': ['Required'],
				reason: ['Required'],
			},
		});
		expect(validate(c, { title: blank }, { partial: true, locales }).ok).toBe(false);
	});

	it('keeps the spaces around a value, and other languages and optional fields may be blank', () => {
		const data = { ...good, title: '  a  ', body: text(' c '), local: { en: ' d ', bg: ' ' } };
		expect(validate(c, data, { locales })).toEqual({ ok: true, data });
		const optional: Collection = { slug: 'notes', fields: [{ name: 'title', type: 'text' }] };
		expect(validate(optional, { title: '  ' })).toEqual({ ok: true, data: { title: '  ' } });
	});
});
