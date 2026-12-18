import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { $derived, $effect } from '@re-runes/angular';
import { resource } from '@re-runes/angular/reactivity';
import { type Sort, sorts } from '@store/shared';
import { readShop, shopQuery } from '../core/lists';
import { Seo, sameIn } from '../core/seo';
import { Store } from '../core/store';
import type { ShopView } from '../core/views';
import { Pager } from '../ui/pager.component';
import { ProductCard } from '../ui/product-card.component';
import { PageBase } from './page-base';

/**
 * The shop's list. The query of the address says what to show, and the page stays when it changes. The list of each filter, sort and page that was seen is kept, so going back shows it at once.
 * The server fetched the first list and sent it with the page, and the browser starts from it without asking again.
 */
@Component({
	selector: 'app-shop',
	imports: [RouterLink, ProductCard, Pager],
	templateUrl: './shop.component.html',
})
export class ShopPage extends PageBase {
	private readonly store = inject(Store);
	private readonly seo = inject(Seo);
	private readonly route = inject(ActivatedRoute);
	private readonly resolved: ShopView = this.route.snapshot.data['view'];
	protected readonly categories = this.resolved.categories;
	private readonly address = toSignal(this.route.queryParams, { initialValue: this.route.snapshot.queryParams });
	protected readonly sortKeys = Object.keys(sorts) as Sort[];
	protected readonly query = $derived(readShop(this.address(), this.categories));
	/** The query without its page, for the pager. */
	protected readonly base = $derived(shopQuery(this.query.category, this.query.sort, 1));
	protected readonly products = resource(
		() => ({ category: this.query.category, sort: this.query.sort, page: this.query.page }),
		(params) => this.store.api.products(this.locale(), params),
		{ hydrate: this.resolved.hydrate, keepPrevious: true, staleTime: 60_000, name: 'products' },
	);

	constructor() {
		super();
		// the language switcher goes to this page as it is now
		$effect(() => {
			const search = new URLSearchParams(shopQuery(this.query.category, this.query.sort, this.query.page)).toString();
			this.seo.alternates.set(sameIn('shop', search ? `?${search}` : ''));
		});
	}

	/** The query of a link that picks a category (or none) and keeps the sort. */
	protected pick(category: string | null) {
		return shopQuery(category ?? undefined, this.query.sort, 1);
	}
}
