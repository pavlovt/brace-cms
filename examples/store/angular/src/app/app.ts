import { afterNextRender, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { cartKey } from '@store/shared';
import { CartService } from './core/cart';

@Component({
	selector: 'app-root',
	imports: [RouterOutlet],
	template: `<router-outlet />`,
})
export class App {
	constructor() {
		const cart = inject(CartService);
		// the page can be used once the browser has taken it over: the tests wait for this before they click
		afterNextRender(() => {
			cart.load();
			addEventListener('storage', (e: StorageEvent) => e.key === cartKey && cart.load());
			document.documentElement.dataset['ready'] = 'true';
		});
	}
}
