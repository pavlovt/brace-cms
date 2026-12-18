import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { fill, formatDate, formatMoney, href, mediaUrl, messages, priceRange, soldOut, type Locale, type Post, type Product } from '@store/shared';
import { Store } from '../core/store';

@Component({
	selector: 'li[app-product-card]',
	imports: [RouterLink],
	host: { class: 'card' },
	template: `
		@if (image(); as src) {
			<img class="card__image" [src]="src" alt="" loading="lazy" width="400" height="300" />
		}
		<div class="card__body">
			@if (product().category; as category) {
				<span class="card__meta">{{ category.name }}</span>
			}
			<h3 class="card__title">
				<a [routerLink]="link()">{{ product().title }}</a>
			</h3>
			<p class="card__meta">{{ product().summary }}</p>
			<p class="price">
				{{ range().varies ? from() : price() }}
				@if (out()) {
					<span class="tag tag--out">{{ t().shop.soldOut }}</span>
				}
			</p>
		</div>
	`,
})
export class ProductCard {
	readonly product = input.required<Product>();
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly t = computed(() => messages[this.locale()]);
	protected readonly range = computed(() => priceRange(this.product()));
	protected readonly price = computed(() => formatMoney(this.range().from, this.locale()));
	protected readonly from = computed(() => fill(this.t().shop.from, { price: this.price() }));
	protected readonly image = computed(() => mediaUrl(this.store.cmsUrl, this.product().image));
	protected readonly out = computed(() => soldOut(this.product()));
	protected readonly link = computed(() => href(this.locale(), 'shop', this.product().slug));
}

@Component({
	selector: 'li[app-post-card]',
	imports: [RouterLink],
	host: { class: 'card' },
	template: `
		@if (image(); as src) {
			<img class="card__image" [src]="src" alt="" loading="lazy" width="400" height="210" />
		}
		<div class="card__body">
			@if (post().publishedOn; as date) {
				<span class="card__meta">{{ formatDate(date, locale()) }}</span>
			}
			<h3 class="card__title">
				<a [routerLink]="link()">{{ post().title }}</a>
			</h3>
			<p>{{ post().excerpt }}</p>
			<span class="card__meta">{{ t().blog.more }}</span>
		</div>
	`,
})
export class PostCard {
	readonly post = input.required<Post>();
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly formatDate = formatDate;
	protected readonly t = computed(() => messages[this.locale()]);
	protected readonly image = computed(() => mediaUrl(this.store.cmsUrl, this.post().cover));
	protected readonly link = computed(() => href(this.locale(), 'blog', this.post().slug));
}
