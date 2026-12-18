// The only code that talks to brace-cms. Plain `fetch`, so it runs the same in Node (server rendering) and in the browser
// (the cart, checkout and contact form), and every framework in this folder uses it as it is.
import type { Locale } from './locales.js';
import type { Category, Checkout, Faq, List, Page, Post, Product, Settings, Slugs } from './types.js';

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
	) {
		super(`the CMS answered ${status}`);
	}
}

export type Query = Record<string, string | number | boolean | undefined>;

/** What the product list can be sorted by; each maps to a field of the CMS, and nothing else is ever sent. */
export const sorts = { title: 'title', price: 'price.amount', '-price': '-price.amount' } as const;
export type Sort = keyof typeof sorts;
export const isSort = (value: unknown): value is Sort => typeof value === 'string' && Object.hasOwn(sorts, value);

export interface CartItem {
	product: string;
	variant?: string;
	quantity: number;
}

export function createApi(baseUrl: string, fetchFn: typeof fetch = fetch) {
	const root = baseUrl.replace(/\/+$/, '');

	async function request<T>(path: string, query: Query = {}, init?: RequestInit): Promise<T> {
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
		const text = params.toString();
		const res = await fetchFn(`${root}/api${path}${text ? `?${text}` : ''}`, init);
		const raw = await res.text();
		const body = raw ? JSON.parse(raw) : null;
		if (!res.ok) throw new ApiError(res.status, body);
		return body as T;
	}
	/** The one entry, or null when there is none. */
	async function one<T>(path: string, query: Query = {}): Promise<T | null> {
		try {
			return await request<T>(path, query);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) return null;
			throw e;
		}
	}
	/** The first entry of a list whose slug (in this language) is `slug`. */
	async function bySlug<T>(collection: string, locale: Locale, slug: string, depth = 1): Promise<T | null> {
		const list = await request<List<T>>(`/${collection}`, {
			locale,
			depth,
			limit: 1,
			'where[slug][eq]': slug,
		});
		return list.docs[0] ?? null;
	}
	/** The slug of an entry in each language, to link a page to its translation. */
	async function slugsOf(collection: string, id: string): Promise<Slugs | null> {
		const doc = await one<{ slug: Slugs }>(`/${collection}/${encodeURIComponent(id)}`, { locale: 'all', select: 'slug' });
		return doc?.slug ?? null;
	}

	return {
		settings: (locale: Locale) => request<Settings>('/settings', { locale }),
		categories: (locale: Locale) => request<List<Category>>('/categories', { locale, sort: 'order' }).then((l) => l.docs),

		products: (
			locale: Locale,
			{
				category,
				featured,
				sort = 'title',
				page = 1,
				limit = 12,
				ids,
			}: { category?: string; featured?: boolean; sort?: Sort; page?: number; limit?: number; ids?: string[] } = {},
		) =>
			request<List<Product>>('/products', {
				locale,
				depth: 1,
				page,
				limit,
				sort: sorts[sort],
				'where[category][eq]': category,
				'where[featured][eq]': featured ? true : undefined,
				'where[id][in]': ids?.length ? ids.join(',') : undefined,
			}),
		product: (locale: Locale, slug: string) => bySlug<Product>('products', locale, slug),
		productSlugs: (id: string) => slugsOf('products', id),

		posts: (locale: Locale, { page = 1, limit = 6, featured }: { page?: number; limit?: number; featured?: boolean } = {}) =>
			request<List<Post>>('/posts', {
				locale,
				depth: 1,
				page,
				limit,
				sort: '-publishedOn',
				'where[featured][eq]': featured ? true : undefined,
			}),
		post: (locale: Locale, slug: string) => bySlug<Post>('posts', locale, slug, 2),
		postSlugs: (id: string) => slugsOf('posts', id),
		/** The posts that mention a product. */
		postsAbout: (locale: Locale, product: string) =>
			request<List<Post>>('/posts', { locale, depth: 1, limit: 3, sort: '-publishedOn', 'where[products][contains]': product }).then(
				(l) => l.docs,
			),

		pages: (locale: Locale) => request<List<Page>>('/pages', { locale, sort: 'order', limit: 50 }).then((l) => l.docs),
		page: (locale: Locale, slug: string) => bySlug<Page>('pages', locale, slug, 0),
		pageSlugs: (id: string) => slugsOf('pages', id),
		faqs: (locale: Locale) => request<List<Faq>>('/faqs', { locale, sort: 'order', limit: 50 }).then((l) => l.docs),

		/** Products and posts that have every word, in this language. */
		async search(locale: Locale, q: string) {
			const search = q.trim().slice(0, 100);
			if (!search) return { products: [] as Product[], posts: [] as Post[] };
			const [products, posts] = await Promise.all([
				request<List<Product>>('/products', { locale, depth: 1, search, limit: 12 }),
				request<List<Post>>('/posts', { locale, depth: 1, search, limit: 12 }),
			]);
			return { products: products.docs, posts: posts.docs };
		},

		/** Sends the contact form. Resolves with the submission's id; rejects with `ApiError` when it is refused. */
		sendContact: (form: { name: string; email: string; message: string }) =>
			request<{ id: string }>('/forms/contact', {}, jsonPost(form)),

		/**
		 * Opens a Stripe Checkout page for the cart. The prices come from the CMS, never from the cart. Rejects with
		 * `ApiError`: 404 `not_found` (the shop has no such product), 409 `out_of_stock`, 502 when Stripe or its key is
		 * missing, and so on.
		 */
		checkout: (items: CartItem[], locale: Locale, email?: string) =>
			request<Checkout>('/shop/checkout', {}, jsonPost({ items, locale, ...(email ? { email } : {}) })),
	};
}

export type Api = ReturnType<typeof createApi>;

const jsonPost = (body: unknown): RequestInit => ({
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify(body),
});

/** Which message of `cart.errors` says why a checkout was refused. */
export function checkoutError(error: unknown): 'not_found' | 'out_of_stock' | 'per_customer_limit' | 'too_many' | 'unavailable' | 'other' {
	if (!(error instanceof ApiError)) return 'other';
	const body = (error.body ?? {}) as { error?: string; item?: number };
	// without a Stripe key the CMS has no shop, so there is no such route; a product that is gone names its `item`
	if (error.status === 404) return body.item === undefined ? 'unavailable' : 'not_found';
	if (error.status === 429) return 'too_many';
	if (error.status === 409 && body.error === 'out_of_stock') return 'out_of_stock';
	if (error.status === 409 && body.error === 'per_customer_limit') return 'per_customer_limit';
	return 'other';
}
