import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { $derived, $state } from '@re-runes/angular';
import {
	type CartLine,
	cartTotal,
	checkoutError,
	checkoutItems,
	formatMoney,
	href,
	type Locale,
	messages,
} from '@store/shared';
import { cart } from '../core/cart.rune';
import { Store } from '../core/store';

@Component({
	selector: 'app-cart',
	imports: [RouterLink],
	templateUrl: './cart-view.component.html',
})
export class CartView {
	readonly locale = input.required<Locale>();
	private readonly store = inject(Store);
	protected readonly cart = cart;
	protected readonly t = $derived(messages[this.locale()]);
	protected readonly shop = $derived(href(this.locale(), 'shop'));
	protected readonly total = $derived(formatMoney(cartTotal(cart.lines), this.locale()));
	protected email = $state('');
	protected busy = $state(false);
	protected problem = $state('');

	protected money = (unit: CartLine['unit']) => formatMoney(unit, this.locale());
	protected productLink = (line: CartLine) => href(this.locale(), 'shop', line.slug);

	protected typed(line: CartLine, event: Event) {
		// while typing, only a number that makes sense counts: an empty box is not "remove"
		const n = (event.target as HTMLInputElement).valueAsNumber;
		if (n >= 1) cart.set(line, n);
	}
	protected reset(event: Event, line: CartLine) {
		(event.target as HTMLInputElement).value = String(line.quantity);
	}
	protected async pay(event: Event) {
		event.preventDefault();
		this.busy = true;
		this.problem = '';
		try {
			// the CMS reads every price again; the cart sends only what and how many
			const { url } = await this.store.api.checkout(checkoutItems(cart.lines), this.locale(), this.email.trim() || undefined);
			location.href = url;
		} catch (e) {
			this.problem = this.t.cart.errors[checkoutError(e)];
			this.busy = false;
		}
	}
}
