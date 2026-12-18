// What each page needs, read from the CMS by the router before the page is drawn (a "resolver"). The same function
// sets the page's <head>, and says "404" to the server when there is nothing at the address.
import { inject } from '@angular/core';
import type { ActivatedRouteSnapshot, ResolveFn } from '@angular/router';
import {
	defaultLocale,
	type Category,
	type Faq,
	href,
	isLocale,
	isSort,
	locales,
	type Locale,
	messages,
	type List,
	type Page,
	type Post,
	type Product,
	type Settings,
	type Slugs,
	type Sort,
} from '@store/shared';
import { Seo, sameIn } from './seo';
import { type ShellData, Store } from './store';

interface Context {
	route: ActivatedRouteSnapshot;
	locale: Locale;
	store: Store;
	seo: Seo;
	settings: Settings;
	t: (typeof messages)[Locale];
}

function localeOf(route: ActivatedRouteSnapshot): Locale {
	for (const snapshot of route.pathFromRoot) {
		const value = snapshot.params['locale'] ?? snapshot.data['locale'];
		if (isLocale(value)) return value;
	}
	return defaultLocale;
}

/** A resolver that has the language, the site's settings and the services at hand. */
function view<T>(run: (context: Context) => Promise<T>): ResolveFn<T> {
	return (route) => {
		const store = inject(Store);
		const seo = inject(Seo);
		const locale = localeOf(route);
		return (async () => {
			// the parent route has read the shell already; a page that is asked for on its own reads it itself
			const parent = route.pathFromRoot.map((s) => s.data['shell'] as ShellData | undefined).find(Boolean);
			const settings = (parent ?? (await store.shell(locale))).settings;
			return run({ route, locale, store, seo, settings, t: messages[locale] });
		})();
	};
}

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);
const pageNumber = (value: unknown) => {
	const n = Number(first(value));
	return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
};
/** A page whose address has a different slug in each language. */
const slugged = (slugs: Slugs | null, fallback: Record<Locale, string>, ...section: string[]) =>
	slugs ? (Object.fromEntries(locales.map((l) => [l, href(l, ...section, slugs[l])])) as Record<Locale, string>) : fallback;

/** Nothing at this address: the server says 404 and the page says so in the language. */
function missing({ locale, seo, settings, t }: Context): null {
	seo.set({ locale, siteName: settings.siteName, alternates: sameIn(''), title: t.notFound.title });
	seo.notFound();
	return null;
}

export const shellView: ResolveFn<ShellData> = (route) => inject(Store).shell(localeOf(route));

export const notFoundView = view(async (c) => missing(c));

export interface HomeView {
	settings: Settings;
	featured: Product[];
	posts: Post[];
}
export const homeView = view(async ({ locale, store, seo, settings }): Promise<HomeView> => {
	const [featured, posts] = await Promise.all([
		store.cached(`home-products:${locale}`, () => store.api.products(locale, { featured: true, limit: 5 })),
		store.cached(`home-posts:${locale}`, () => store.api.posts(locale, { limit: 3 })),
	]);
	seo.set({ locale, siteName: settings.siteName, alternates: sameIn(''), title: settings.tagline, description: settings.tagline });
	return { settings, featured: featured.docs, posts: posts.docs };
});

/** The query string of the shop for a choice of category, sort and page; what is the default is left out. */
export function shopQuery(category: string | undefined, sort: Sort, page: number): Record<string, string> {
	return {
		...(category ? { category } : {}),
		...(sort !== 'title' ? { sort } : {}),
		...(page > 1 ? { page: String(page) } : {}),
	};
}
export interface ShopView {
	categories: Category[];
	category?: string;
	sort: Sort;
	products: List<Product>;
}
export const shopView = view(async ({ route, locale, store, seo, settings, t }): Promise<ShopView> => {
	const categories = await store.categories(locale);
	// each value of the query is checked against what the shop has; anything else is the default
	const category = categories.find((c) => c.id === first(route.queryParams['category']))?.id;
	const asked = first(route.queryParams['sort']);
	const sort: Sort = isSort(asked) ? asked : 'title';
	const page = pageNumber(route.queryParams['page']);
	const products = await store.cached(`shop:${locale}:${category}:${sort}:${page}`, () =>
		store.api.products(locale, { category, sort, page }),
	);
	const search = new URLSearchParams(shopQuery(category, sort, page)).toString();
	seo.set({
		locale,
		siteName: settings.siteName,
		alternates: sameIn('shop', search ? `?${search}` : ''),
		section: 'shop',
		title: t.shop.title,
	});
	return { categories, category, sort, products };
});

export interface ProductView {
	product: Product;
	posts: Post[];
}
export const productView = view(async (c): Promise<ProductView | null> => {
	const { route, locale, store, seo, settings } = c;
	const slug = String(route.params['slug']);
	const found = await store.cached(`product:${locale}:${slug}`, async () => {
		const product = await store.api.product(locale, slug);
		if (!product) return null;
		const [slugs, posts] = await Promise.all([store.api.productSlugs(product.id), store.api.postsAbout(locale, product.id)]);
		return { product, slugs, posts };
	});
	if (!found) return missing(c);
	const { product, slugs, posts } = found;
	seo.set({
		locale,
		siteName: settings.siteName,
		alternates: slugged(slugs, sameIn(`shop/${slug}`), 'shop'),
		section: 'shop',
		title: product.seoTitle || product.title,
		description: product.seoDescription || product.summary,
	});
	return { product, posts };
});

export interface BlogView {
	posts: List<Post>;
}
export const blogView = view(async ({ route, locale, store, seo, settings, t }): Promise<BlogView> => {
	const page = pageNumber(route.queryParams['page']);
	const posts = await store.cached(`blog:${locale}:${page}`, () => store.api.posts(locale, { page, limit: 9 }));
	seo.set({ locale, siteName: settings.siteName, alternates: sameIn('blog'), section: 'blog', title: t.blog.title });
	return { posts };
});

export interface PostView {
	post: Post;
}
export const postView = view(async (c): Promise<PostView | null> => {
	const { route, locale, store, seo, settings } = c;
	const slug = String(route.params['slug']);
	const found = await store.cached(`post:${locale}:${slug}`, async () => {
		const post = await store.api.post(locale, slug);
		return post ? { post, slugs: await store.api.postSlugs(post.id) } : null;
	});
	if (!found) return missing(c);
	const { post, slugs } = found;
	seo.set({
		locale,
		siteName: settings.siteName,
		alternates: slugged(slugs, sameIn(`blog/${slug}`), 'blog'),
		section: 'blog',
		title: post.seoTitle || post.title,
		description: post.seoDescription || post.excerpt,
	});
	return { post };
});

export interface SearchView {
	q: string;
	products: Product[];
	posts: Post[];
}
export const searchView = view(async ({ route, locale, store, seo, settings, t }): Promise<SearchView> => {
	const q = String(first(route.queryParams['q']) ?? '').trim().slice(0, 100);
	const results = await store.cached(`search:${locale}:${q}`, () => store.api.search(locale, q));
	seo.set({
		locale,
		siteName: settings.siteName,
		alternates: sameIn('search', q ? `?q=${encodeURIComponent(q)}` : ''),
		title: t.search.title,
	});
	return { q, ...results };
});

export interface CmsPageView {
	page: Page;
	faqs: Faq[];
}
export const cmsPageView = view(async (c): Promise<CmsPageView | null> => {
	const { route, locale, store, seo, settings } = c;
	const slug = String(route.params['slug']);
	const found = await store.cached(`page:${locale}:${slug}`, async () => {
		const page = await store.api.page(locale, slug);
		if (!page) return null;
		const [slugs, faqs] = await Promise.all([store.api.pageSlugs(page.id), page.template === 'faq' ? store.api.faqs(locale) : []]);
		return { page, slugs, faqs };
	});
	if (!found) return missing(c);
	const { page, slugs, faqs } = found;
	seo.set({
		locale,
		siteName: settings.siteName,
		alternates: slugged(slugs, sameIn(slug)),
		section: page.slug,
		title: page.seoTitle || page.title,
		description: page.seoDescription || page.summary,
	});
	return { page, faqs };
});

/** A page whose content is the site's own (the cart, the contact form, ...): only its head is set. */
export const plainView = (path: string, section: string | undefined, text: (t: Context['t']) => { title: string; intro?: string }) =>
	view(async ({ locale, seo, settings, t }) => {
		const { title, intro } = text(t);
		seo.set({ locale, siteName: settings.siteName, alternates: sameIn(path), section, title, description: intro });
		return true;
	});
