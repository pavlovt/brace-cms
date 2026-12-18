import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { fill, formatMoney, mediaUrl, priceRange } from '@store/shared';
import { Store } from '../core/store';
import type { ProductView } from '../core/views';
import { AddToCart } from '../ui/add-to-cart.component';
import { NotFound } from '../ui/not-found.component';
import { PostCard } from '../ui/post-card.component';
import { Prose } from '../ui/prose.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-product',
	imports: [RouterLink, AddToCart, PostCard, Prose, NotFound],
	templateUrl: './product.component.html',
})
export class ProductPage extends PageBase {
	readonly view = input.required<ProductView | null>();
	private readonly store = inject(Store);
	protected readonly image = $derived(mediaUrl(this.store.cmsUrl, this.view()?.product.image));
	protected readonly price = $derived.by(() => {
		const product = this.view()?.product;
		if (!product) return '';
		const range = priceRange(product);
		const price = formatMoney(range.from, this.locale());
		return range.varies ? fill(this.t.shop.from, { price }) : price;
	});
}
