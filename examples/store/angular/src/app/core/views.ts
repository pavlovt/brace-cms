// What each page needs, read from the CMS by the router before the page is drawn (a "resolver"). The same function
// sets the page's <head>, and says "404" to the server when there is nothing at the address.
import { inject } from '@angular/core';
import { type ResourceDehydrated, resource } from '@re-runes/angular/reactivity';
import type { ActivatedRouteSnapshot, ResolveFn } from '@angular/router';
import {
	defaultLocale,
	type Category,
	type Faq,
	href,
	isLocale,
	locales,
	type Locale,
	messages,
	type List,
	type Page,
	type Post,
	type Product,
	type Settings,
	type Slugs,
} from '@store/shared';
import { readBlog, readShop, shopQuery } from './lists';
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

export interface ShopView {
	categories: Category[];
	/** The first list, fetched on the server, for the page's resource to start from. */
	hydrate: ResourceDehydrated<List<Product>>;
}
export const shopView = view(async ({ route, locale, store, seo, settings, t }): Promise<ShopView> => {
	const categories = await store.categories(locale);
	const query = readShop(route.queryParams, categories);
	// The resource is made for this request: its first list is fetched here, and sent to the browser with the page.
	const hydrate = await store.cached(`shop:${locale}:${JSON.stringify(query)}`, async () => {
		const initial = resource(
			() => query,
			(params) => store.api.products(locale, params),
		);
		await initial.load();
		return initial.dehydrate()!;
	});
	const search = new URLSearchParams(shopQuery(query.category, query.sort, query.page)).toString();
	seo.set({
		locale,
		siteName: settings.siteName,
		alternates: sameIn('shop', search ? `?${search}` : ''),
		section: 'shop',
		title: t.shop.title,
	});
	return { categories, hydrate };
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
	hydrate: ResourceDehydrated<List<Post>>;
}
export const blogView = view(async ({ route, locale, store, seo, settings, t }): Promise<BlogView> => {
	const page = readBlog(route.queryParams);
	const hydrate = await store.cached(`blog:${locale}:${page}`, async () => {
		const initial = resource(
			() => page,
			(n) => store.api.posts(locale, { page: n, limit: 9 }),
		);
		await initial.load();
		return initial.dehydrate()!;
	});
	seo.set({ locale, siteName: settings.siteName, alternates: sameIn('blog'), section: 'blog', title: t.blog.title });
	return { hydrate };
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
