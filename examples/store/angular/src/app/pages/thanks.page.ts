import { afterNextRender, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { cart } from '../core/cart.rune';
import { PageBase } from './page-base';

@Component({
	selector: 'app-thanks',
	imports: [RouterLink],
	templateUrl: './thanks.component.html',
})
export class ThanksPage extends PageBase {
	constructor() {
		super();
		// the payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose
		afterNextRender(() => cart.clear());
	}
}
