import { beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import {
	CmsError,
	createClient,
	type BooleanFilter,
	type Client,
	type DateFilter,
	type DatetimeFilter,
	type ExistsFilter,
	type IdFilter,
	type IdsFilter,
	type Media,
	type NumberFilter,
	type SelectFilter,
	type TextFilter,
} from '@brace-cms/schema/client';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import config from './fixtures/config.ts';
import type { Authors, Schema } from './fixtures/cms-types.ts';
import { kindOps } from './where.ts';

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
let cms: Client<Schema>;
let anon: Client<Schema>;
const ids: Record<'ann' | 'first' | 'second' | 'page', string> = { ann: '', first: '', second: '', page: '' };

const url = 'http://cms.test/';
const through = async (u: string, init?: RequestInit) => app.request(u, init);
const send = async (method: string, path: string, body: unknown) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
		body: JSON.stringify(body),
	});
	expect(res.ok, await res.clone().text()).toBe(true);
	return (await res.json()) as { id: string };
};

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
	});
	token = ((await setup.json()) as { token: string }).token;
	cms = createClient<Schema>({ url, token, fetch: through });
	anon = createClient<Schema>({ url, fetch: through });

	ids.ann = (await send('POST', '/api/authors?publish=1', { name: 'Ann' })).id;
	ids.first = (
		await send('POST', '/api/blog-posts?publish=1', {
			title: 'First post',
			kind: 'news',
			views: 5,
			price: { amount: 1250, currency: 'EUR' },
			deposit: { amount: 300, currency: 'EUR' },
			featured: true,
			day: '2026-01-10',
			at: '2026-01-10T10:00:00.000Z',
			author: ids.ann,
			notes: 'private',
			content: [{ blockType: 'hero', heading: 'Hello' }],
		})
	).id;
	ids.second = (
		await send('POST', '/api/blog-posts?publish=1', {
			title: 'Second post',
			kind: 'guide',
			video: 'https://example.com/v',
			views: 20,
			price: { amount: 99900, currency: 'USD' },
			day: '2026-03-01',
			at: '2026-03-01T10:00:00.000Z',
			related: [ids.first],
		})
	).id;
	await send('PATCH', `/api/blog-posts/${ids.first}?locale=bg&publish=1`, { title: 'Първа' });
	ids.page = (await send('POST', '/api/pages', { title: 'Page' })).id;
});

const found = async (list: Promise<{ docs: { id: string }[] }>) => (await list).docs.map((doc) => doc.id).sort();

describe('client', () => {
	it('lists and gets, typed by the config', async () => {
		const { docs, total, limit } = await cms['blog-posts'].list({ sort: '-views' });
		expect({ total, limit }).toEqual({ total: 2, limit: 20 });
		expect(docs.map((doc) => doc.id)).toEqual([ids.second, ids.first]);

		const post = (await cms['blog-posts'].get(ids.first))!;
		expect(post).toMatchObject({ title: 'First post', author: ids.ann, seo: {}, links: [] });
		expectTypeOf(post.title).toEqualTypeOf<string>();
		expectTypeOf(post.views).toEqualTypeOf<number | null | undefined>();
		expectTypeOf(post.kind).toEqualTypeOf<'news' | 'guide'>();
		expectTypeOf(post.price).toEqualTypeOf<{ amount: number; currency: string } | null | undefined>();
		expectTypeOf(post.deposit).toEqualTypeOf<{ amount: number; currency: 'EUR' } | null | undefined>();
		expect(post.price).toEqual({ amount: 1250, currency: 'EUR' });
		expectTypeOf(post.author).toEqualTypeOf<string | null | undefined>();
		expectTypeOf(post.publishedAt).toEqualTypeOf<string>();
		expectTypeOf(post.seo.title).toEqualTypeOf<string | null | undefined>();
		const [block] = post.content;
		if (block.blockType === 'hero') expectTypeOf(block.heading).toEqualTypeOf<string>();

		expect((await cms['blog-posts'].list({ limit: 1, page: 2, sort: 'views' })).docs.map((d) => d.id)).toEqual([
			ids.second,
		]);
		expect(await found(cms['blog-posts'].list({ q: 'Second' }))).toEqual([ids.second]);
		expect(await found(cms['blog-posts'].list({ search: 'second' }))).toEqual([ids.second]);
		expect(await cms['blog-posts'].get('missing')).toBeNull();
	});

	it('filters by each kind of field', async () => {
		const posts = cms['blog-posts'];
		const both = [ids.first, ids.second].sort();
		expect(await found(posts.list({ where: { kind: { eq: 'news' } } }))).toEqual([ids.first]);
		expect(await found(posts.list({ where: { kind: { in: ['news', 'guide'] } } }))).toEqual(both);
		expect(await found(posts.list({ where: { views: { gt: 5 } } }))).toEqual([ids.second]);
		// a money field is filtered and sorted by its amount and its currency
		expect(await found(posts.list({ where: { 'price.amount': { gte: 2000 } } }))).toEqual([ids.second]);
		expect(await found(posts.list({ where: { 'price.currency': { eq: 'EUR' } } }))).toEqual([ids.first]);
		expect((await posts.list({ sort: '-price.amount' })).docs.map((d) => d.id)).toEqual([ids.second, ids.first]);
		expect((await posts.list({ sort: 'price.amount' })).docs.map((d) => d.id)).toEqual([ids.first, ids.second]);
		expect(await found(posts.list({ where: { featured: { eq: true } } }))).toEqual([ids.first]);
		expect(await found(posts.list({ where: { day: { lte: '2026-01-10' } } }))).toEqual([ids.first]);
		expect(await found(posts.list({ where: { at: { gte: new Date('2026-02-01') } } }))).toEqual([ids.second]);
		expect(await found(posts.list({ where: { title: { contains: 'First' } } }))).toEqual([ids.first]);
		expect(await found(posts.list({ where: { related: { contains: ids.first } } }))).toEqual([ids.second]);
		expect(await found(posts.list({ where: { author: { exists: false } } }))).toEqual([ids.second]);
		expect(await found(posts.list({ where: { id: { nin: [ids.first] }, views: { gte: 1 } } }))).toEqual([ids.second]);
	});

	it('has the conditions the API has', () => {
		const equality = { eq: '', ne: '', in: [], nin: [], exists: true };
		const ordered = { ...equality, lt: '', lte: '', gt: '', gte: '' };
		const samples = {
			text: { ...equality, contains: '' } satisfies Required<TextFilter>,
			select: equality satisfies Required<SelectFilter<string>>,
			number: {
				eq: 0,
				ne: 0,
				in: [],
				nin: [],
				exists: true,
				lt: 0,
				lte: 0,
				gt: 0,
				gte: 0,
			} satisfies Required<NumberFilter>,
			date: ordered satisfies Required<DateFilter>,
			datetime: ordered satisfies Required<DatetimeFilter>,
			boolean: { eq: true, ne: true, exists: true } satisfies Required<BooleanFilter>,
			id: equality satisfies Required<IdFilter>,
			ids: { contains: '', in: [], nin: [], exists: true } satisfies Required<IdsFilter>,
			other: { exists: true } satisfies Required<ExistsFilter>,
		};
		expect(Object.keys(samples).sort()).toEqual(Object.keys(kindOps).sort());
		for (const [kind, sample] of Object.entries(samples)) {
			expect(Object.keys(sample).sort(), kind).toEqual([...kindOps[kind as keyof typeof kindOps]].sort());
		}
	});

	it('selects fields, and fills in relations the caller may read', async () => {
		const picked = (await cms['blog-posts'].get(ids.first, { select: ['title'] }))!;
		expect(Object.keys(picked).sort()).toEqual(['id', 'title']);
		expectTypeOf(picked).toEqualTypeOf<{ id: string; title: string }>();

		const post = (await cms['blog-posts'].get(ids.first, { depth: 1 }))!;
		expect(post.author).toMatchObject({ name: 'Ann' });
		expectTypeOf(post.author).toEqualTypeOf<Authors | string | null | undefined>();
		expectTypeOf(post.cover).toEqualTypeOf<Media | null | undefined>();
		// authors aren't public, so the relation stays an id
		expect((await anon['blog-posts'].get(ids.first, { depth: 1 }))!.author).toBe(ids.ann);
	});

	it('reads one language, falling back to the default', async () => {
		const bulgarian = createClient<Schema>({ url, token, locale: 'bg', fetch: through });
		for (const post of [
			await cms['blog-posts'].get(ids.first, { locale: 'bg' }),
			await bulgarian['blog-posts'].get(ids.first),
		]) {
			expect(post!.title).toBe('Първа');
		}
		expect((await bulgarian['blog-posts'].get(ids.second))!.title).toBe('Second post');
	});

	it('reads drafts with a token that may', async () => {
		const page = (await cms.pages.get(ids.page, { draft: true }))!;
		expect(page).toMatchObject({ title: 'Page', status: 'draft', stage: 'draft', publishedAt: null });
		expectTypeOf(page.publishedAt).toEqualTypeOf<string | null>();
		expectTypeOf(page.stage).toEqualTypeOf<'draft' | 'review'>();
		const post = (await cms['blog-posts'].get(ids.first, { draft: true }))!;
		expectTypeOf(post).not.toHaveProperty('stage');

		const refused = await anon.pages.get(ids.page, { draft: true }).catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(CmsError);
		expect(refused).toMatchObject({ status: 401, error: 'unauthorized' });
	});

	it('reads one site', async () => {
		const shop = createClient<Schema>({ url, token, site: 'shop', fetch: through });
		expect((await shop['blog-posts'].list()).total).toBe(0);
		expect(await shop['blog-posts'].get(ids.first)).toBeNull();
		expect((await cms['blog-posts'].list({ site: 'shop' })).total).toBe(0);
	});

	it('reads a singleton once it exists', async () => {
		expect(await cms.settings.get()).toBeNull();
		await send('PATCH', '/api/settings?publish=1', { siteName: 'Site' });
		expect((await cms.settings.get())!.siteName).toBe('Site');
	});

	it('throws what the API refuses', async () => {
		await expect(cms['blog-posts'].list({ depth: 5 as never })).rejects.toMatchObject({
			status: 400,
			error: 'invalid',
			issues: { depth: expect.any(Array) },
		});
		await expect(cms['blog-posts'].list({ where: { kind: { in: ['a,b'] as never } } })).rejects.toThrow('has a comma');
	});
});

// never called: `pnpm check` fails when one of these stops being an error
export function typeErrors(cms: Client<Schema>) {
	const posts = cms['blog-posts'];
	// @ts-expect-error no such field
	void posts.list({ where: { nope: { eq: 'x' } } });
	// @ts-expect-error no such option of the select field
	void posts.list({ where: { kind: { eq: 'other' } } });
	// @ts-expect-error numbers have no `contains`
	void posts.list({ where: { views: { contains: '1' } } });
	// @ts-expect-error a field with a read rule can't be filtered by
	void posts.list({ where: { notes: { eq: 'x' } } });
	// @ts-expect-error rich text only takes `exists`
	void posts.list({ where: { body: { eq: 'x' } } });
	// @ts-expect-error a list of ids has no `eq`
	void posts.list({ where: { related: { eq: 'x' } } });
	// @ts-expect-error too deep
	void posts.list({ depth: 4 });
	// @ts-expect-error no such locale
	void posts.list({ locale: 'de' });
	// @ts-expect-error no such site
	void posts.list({ site: 'other' });
	// @ts-expect-error no such field to select
	void posts.list({ select: ['nope'] });
	// @ts-expect-error a singleton has no list
	void cms.settings.list;
	// @ts-expect-error no such collection
	void cms.nope;
}
