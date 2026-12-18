import { Component, inject, input } from '@angular/core';
import { $derived, $state } from '@re-runes/angular';
import { fill, type Locale, mediaUrl, messages, type Product, soldOut, stockOf } from '@store/shared';
import { cart } from '../core/cart.rune';
import { Store } from '../core/store';

/** The size and quantity of a product, and the button that puts it in the cart. */
@Component({
	selector: 'app-add-to-cart',
	templateUrl: './add-to-cart.component.html',
})
export class AddToCart {
	readonly product = input.required<Product>();
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly t = $derived(messages[this.locale()]);
	protected readonly variants = $derived(this.product().variants ?? []);
	// starts on the first size that can be bought
	protected variant: string | null = $state(null);
	protected quantity = $state(1);
	protected added = $state(false);
	protected readonly chosen = $derived(this.variant ?? this.variants.find((v) => v.stock !== 0)?.name ?? '');
	protected readonly left = $derived(stockOf(this.product(), this.chosen || undefined));
	protected readonly unavailable = $derived(soldOut(this.product()) || this.left === 0);
	protected readonly low = $derived(this.left !== null && this.left > 0 && this.left <= 5 ? fill(this.t.shop.lowStock, { n: this.left }) : '');
	private readonly unit = $derived(this.variants.find((v) => v.name === this.chosen)?.price ?? this.product().price);

	protected choose(event: Event) {
		this.variant = (event.target as HTMLSelectElement).value;
		this.added = false;
	}
	protected typed(event: Event) {
		const n = (event.target as HTMLInputElement).valueAsNumber;
		if (n >= 1) this.quantity = n;
	}
	protected add(event: Event) {
		event.preventDefault();
		const product = this.product();
		cart.add(
			{
				product: product.id,
				...(this.chosen ? { variant: this.chosen } : {}),
				title: product.title,
				slug: product.slug,
				unit: this.unit,
				image: mediaUrl(this.store.cmsUrl, product.image),
			},
			this.quantity,
		);
		this.added = true;
	}
}
