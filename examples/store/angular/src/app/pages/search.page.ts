import { Component, input } from '@angular/core';
import { $derived } from '@re-runes/angular';
import { fill } from '@store/shared';
import type { SearchView } from '../core/views';
import { PostCard } from '../ui/post-card.component';
import { ProductCard } from '../ui/product-card.component';
import { PageBase } from './page-base';

@Component({
	selector: 'app-search',
	imports: [ProductCard, PostCard],
	templateUrl: './search.component.html',
})
export class SearchPage extends PageBase {
	readonly view = input.required<SearchView>();
	protected readonly found = $derived(this.view().products.length + this.view().posts.length);
	protected readonly none = $derived(fill(this.t.search.none, { q: this.view().q }));
	protected readonly results = $derived(fill(this.t.search.results, { n: this.found, q: this.view().q }));
}
