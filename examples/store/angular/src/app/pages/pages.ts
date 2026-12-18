import { Component, Directive, afterNextRender, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { fill, formatDate, formatMoney, href, mediaUrl, messages, priceRange, sorts, type Locale, type Sort } from '@store/shared';
import { CartService } from '../core/cart';
import { Store } from '../core/store';
import {
	shopQuery,
	type BlogView,
	type CmsPageView,
	type HomeView,
	type PostView,
	type ProductView,
	type SearchView,
	type ShopView,
} from '../core/views';
import { PostCard, ProductCard } from '../ui/cards';
import { AddToCart, CartView, ContactForm } from '../ui/forms';
import { NotFound, Pager, Prose } from '../ui/parts';

/** What every page has: the language, and its messages. */
@Directive()
abstract class PageBase {
	readonly locale = input.required<Locale>();
	protected readonly t = computed(() => messages[this.locale()]);
	protected path(...parts: string[]) {
		return href(this.locale(), ...parts);
	}
}

@Component({
	selector: 'app-home',
	imports: [RouterLink, ProductCard, PostCard],
	template: `
		<section class="hero">
			<div class="container">
				<h1>{{ view().settings.tagline }}</h1>
				<p>{{ view().settings.shippingNote }}</p>
				<a class="btn" [routerLink]="path('shop')">{{ t().home.shopAll }}</a>
			</div>
		</section>
		<section class="section container">
			<div class="section__head">
				<h2>{{ t().home.featured }}</h2>
				<a [routerLink]="path('shop')">{{ t().home.shopAll }}</a>
			</div>
			<ul class="grid" data-testid="products">
				@for (product of view().featured; track product.id) {
					<li app-product-card [product]="product" [locale]="locale()"></li>
				}
			</ul>
		</section>
		<section class="section container">
			<div class="section__head">
				<h2>{{ t().home.latest }}</h2>
				<a [routerLink]="path('blog')">{{ t().home.readAll }}</a>
			</div>
			<ul class="grid posts" data-testid="posts">
				@for (post of view().posts; track post.id) {
					<li app-post-card [post]="post" [locale]="locale()"></li>
				}
			</ul>
		</section>
	`,
})
export class HomePage extends PageBase {
	readonly view = input.required<HomeView>();
}

@Component({
	selector: 'app-shop',
	imports: [RouterLink, ProductCard, Pager],
	template: `
		<div class="page container">
			<h1>{{ t().shop.title }}</h1>
			<div class="filters">
				<nav [attr.aria-label]="t().shop.categories">
					<ul>
						<li>
							<a [routerLink]="path('shop')" [queryParams]="query(null)" [attr.aria-current]="!view().category ? 'true' : null">{{ t().shop.all }}</a>
						</li>
						@for (c of view().categories; track c.id) {
							<li>
								<a [routerLink]="path('shop')" [queryParams]="query(c.id)" [attr.aria-current]="view().category === c.id ? 'true' : null">{{ c.name }}</a>
							</li>
						}
					</ul>
				</nav>
				<!-- a plain GET form: it works before the page's script has loaded, and without it -->
				<form method="get" [action]="path('shop')">
					@if (view().category) {
						<input type="hidden" name="category" [value]="view().category" />
					}
					<label for="sort">{{ t().shop.sortBy }}</label>
					<select id="sort" name="sort">
						@for (key of sortKeys; track key) {
							<option [value]="key" [selected]="key === view().sort">{{ t().shop.sort[key] }}</option>
						}
					</select>
					<button class="btn btn--small" type="submit">{{ t().shop.sortBy }}</button>
				</form>
			</div>
			@if (view().products.docs.length) {
				<ul class="grid" data-testid="products">
					@for (product of view().products.docs; track product.id) {
						<li app-product-card [product]="product" [locale]="locale()"></li>
					}
				</ul>
				<app-pager
					[locale]="locale()"
					[path]="path('shop')"
					[base]="base()"
					[page]="view().products.page"
					[total]="view().products.total"
					[limit]="view().products.limit"
				/>
			} @else {
				<p>{{ t().shop.none }}</p>
			}
		</div>
	`,
})
export class ShopPage extends PageBase {
	readonly view = input.required<ShopView>();
	protected readonly sortKeys = Object.keys(sorts) as Sort[];
	/** The query without its page, for the pager. */
	protected readonly base = computed(() => shopQuery(this.view().category, this.view().sort, 1));
	/** The query of a link that picks a category (or none) and keeps the sort. */
	protected query(category: string | null) {
		return shopQuery(category ?? undefined, this.view().sort, 1);
	}
}

@Component({
	selector: 'app-product',
	imports: [RouterLink, AddToCart, PostCard, Prose, NotFound],
	template: `
		@if (view(); as v) {
			<div class="page container">
				<nav class="breadcrumb" aria-label="Breadcrumb">
					<a [routerLink]="path('shop')">{{ t().shop.back }}</a>
				</nav>
				<div class="product">
					@if (image(); as src) {
						<img class="product__image" [src]="src" [alt]="v.product.title" width="800" height="800" />
					}
					<div>
						<h1>{{ v.product.title }}</h1>
						@if (v.product.category; as category) {
							<p class="card__meta">{{ category.name }}</p>
						}
						<p class="product__price" data-testid="price">{{ price() }}</p>
						<p class="lead">{{ v.product.summary }}</p>
						<app-add-to-cart [product]="v.product" [locale]="locale()" />
						<app-prose [value]="v.product.description" />
					</div>
				</div>
				@if (v.posts.length) {
					<section class="section">
						<h2>{{ t().shop.related }}</h2>
						<ul class="grid posts" data-testid="posts">
							@for (post of v.posts; track post.id) {
								<li app-post-card [post]="post" [locale]="locale()"></li>
							}
						</ul>
					</section>
				}
			</div>
		} @else {
			<app-not-found [locale]="locale()" />
		}
	`,
})
export class ProductPage extends PageBase {
	readonly view = input.required<ProductView | null>();
	private readonly store = inject(Store);
	protected readonly image = computed(() => mediaUrl(this.store.cmsUrl, this.view()?.product.image));
	protected readonly price = computed(() => {
		const product = this.view()?.product;
		if (!product) return '';
		const range = priceRange(product);
		const price = formatMoney(range.from, this.locale());
		return range.varies ? fill(this.t().shop.from, { price }) : price;
	});
}

@Component({
	selector: 'app-blog',
	imports: [PostCard, Pager],
	template: `
		<div class="page container">
			<h1>{{ t().blog.title }}</h1>
			@if (view().posts.docs.length) {
				<ul class="grid posts" data-testid="posts">
					@for (post of view().posts.docs; track post.id) {
						<li app-post-card [post]="post" [locale]="locale()"></li>
					}
				</ul>
				<app-pager
					[locale]="locale()"
					[path]="path('blog')"
					[page]="view().posts.page"
					[total]="view().posts.total"
					[limit]="view().posts.limit"
				/>
			} @else {
				<p>{{ t().blog.none }}</p>
			}
		</div>
	`,
})
export class BlogPage extends PageBase {
	readonly view = input.required<BlogView>();
}

@Component({
	selector: 'app-post',
	imports: [RouterLink, ProductCard, Prose, NotFound],
	template: `
		@if (view(); as v) {
			<article class="page container narrow">
				<nav class="breadcrumb" aria-label="Breadcrumb">
					<a [routerLink]="path('blog')">{{ t().blog.back }}</a>
				</nav>
				<h1>{{ v.post.title }}</h1>
				<p class="post__meta">
					@if (v.post.author; as author) {
						{{ by(author.name) }} ·
					}
					@if (v.post.publishedOn; as date) {
						{{ formatDate(date, locale()) }}
					}
				</p>
				@if (cover(); as src) {
					<img class="post__cover" [src]="src" alt="" width="1200" height="630" />
				}
				<app-prose [value]="v.post.body" />
			</article>
			@if (v.post.products?.length) {
				<section class="section container">
					<h2>{{ t().blog.products }}</h2>
					<ul class="grid" data-testid="products">
						@for (product of v.post.products; track product.id) {
							<li app-product-card [product]="product" [locale]="locale()"></li>
						}
					</ul>
				</section>
			}
		} @else {
			<app-not-found [locale]="locale()" />
		}
	`,
})
export class PostPage extends PageBase {
	readonly view = input.required<PostView | null>();
	private readonly store = inject(Store);
	protected readonly formatDate = formatDate;
	protected readonly cover = computed(() => mediaUrl(this.store.cmsUrl, this.view()?.post.cover));
	protected by(name: string) {
		return fill(this.t().blog.by, { name });
	}
}

@Component({
	selector: 'app-search',
	imports: [ProductCard, PostCard],
	template: `
		<div class="page container">
			<h1>{{ t().search.title }}</h1>
			<form class="search" method="get" [action]="path('search')" role="search">
				<label class="visually-hidden" for="q">{{ t().search.label }}</label>
				<input id="q" name="q" type="search" [value]="view().q" [placeholder]="t().search.placeholder" />
				<button class="btn" type="submit">{{ t().search.button }}</button>
			</form>
			@if (view().q) {
				@if (found() === 0) {
					<p class="notice">{{ text(t().search.none) }}</p>
				} @else {
					<p class="lead">{{ text(t().search.results) }}</p>
					@if (view().products.length) {
						<h2>{{ t().search.products }}</h2>
						<ul class="grid" data-testid="products">
							@for (product of view().products; track product.id) {
								<li app-product-card [product]="product" [locale]="locale()"></li>
							}
						</ul>
					}
					@if (view().posts.length) {
						<h2>{{ t().search.posts }}</h2>
						<ul class="grid posts" data-testid="posts">
							@for (post of view().posts; track post.id) {
								<li app-post-card [post]="post" [locale]="locale()"></li>
							}
						</ul>
					}
				}
			}
		</div>
	`,
})
export class SearchPage extends PageBase {
	readonly view = input.required<SearchView>();
	protected readonly found = computed(() => this.view().products.length + this.view().posts.length);
	protected text(template: string) {
		return fill(template, { n: this.found(), q: this.view().q });
	}
}

@Component({
	selector: 'app-cms-page',
	imports: [Prose, NotFound],
	template: `
		@if (view(); as v) {
			<div class="page container narrow">
				<h1>{{ v.page.title }}</h1>
				<app-prose [value]="v.page.body" />
				@if (v.faqs.length) {
					<div class="faq">
						@for (faq of v.faqs; track faq.id) {
							<details>
								<summary>{{ faq.question }}</summary>
								<p>{{ faq.answer }}</p>
							</details>
						}
					</div>
				}
			</div>
		} @else {
			<app-not-found [locale]="locale()" />
		}
	`,
})
export class CmsPage extends PageBase {
	readonly view = input.required<CmsPageView | null>();
}

@Component({
	selector: 'app-cart-page',
	imports: [CartView],
	template: `
		<div class="page container">
			<h1>{{ t().cart.title }}</h1>
			<app-cart [locale]="locale()" />
		</div>
	`,
})
export class CartPage extends PageBase {}

@Component({
	selector: 'app-contact-page',
	imports: [ContactForm],
	template: `
		<div class="page container narrow">
			<h1>{{ t().contact.title }}</h1>
			<p class="lead">{{ t().contact.intro }}</p>
			<app-contact-form [locale]="locale()" />
		</div>
	`,
})
export class ContactPage extends PageBase {}

@Component({
	selector: 'app-thanks',
	imports: [RouterLink],
	template: `
		<div class="page container narrow">
			<h1>{{ t().thanks.title }}</h1>
			<p class="lead">{{ t().thanks.text }}</p>
			<p>
				<a class="btn" [routerLink]="path('shop')">{{ t().thanks.back }}</a>
			</p>
		</div>
	`,
})
export class ThanksPage extends PageBase {
	constructor() {
		super();
		const cart = inject(CartService);
		// the payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose
		afterNextRender(() => cart.clear());
	}
}

/** For an address that no page has. */
@Component({
	selector: 'app-not-found-page',
	imports: [NotFound],
	template: `<app-not-found [locale]="locale()" />`,
})
export class NotFoundPage extends PageBase {}

