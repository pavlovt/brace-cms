import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { fill, formatMoney, href, type Locale, mediaUrl, messages, type Product, priceRange, soldOut } from '@store/shared';
import { Store } from '../core/store';

@Component({
	selector: 'li[app-product-card]',
	imports: [RouterLink],
	host: { class: 'card' },
	templateUrl: './product-card.component.html',
})
export class ProductCard {
	readonly product = input.required<Product>();
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly t = $derived(messages[this.locale()]);
	protected readonly range = $derived(priceRange(this.product()));
	protected readonly price = $derived(formatMoney(this.range.from, this.locale()));
	protected readonly from = $derived(fill(this.t.shop.from, { price: this.price }));
	protected readonly image = $derived(mediaUrl(this.store.cmsUrl, this.product().image));
	protected readonly out = $derived(soldOut(this.product()));
	protected readonly link = $derived(href(this.locale(), 'shop', this.product().slug));
}
