import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { fill, type Locale, messages } from '@store/shared';

/** Previous and next links of a list, for a page of the list at `path` with the query `base`. */
@Component({
	selector: 'app-pager',
	imports: [RouterLink],
	templateUrl: './pager.component.html',
})
export class Pager {
	readonly locale = input.required<Locale>();
	readonly path = input.required<string>();
	readonly base = input<Record<string, string>>({});
	readonly page = input.required<number>();
	readonly total = input.required<number>();
	readonly limit = input.required<number>();
	protected readonly t = $derived(messages[this.locale()].pagination);
	protected readonly pages = $derived(Math.max(1, Math.ceil(this.total() / this.limit())));
	protected readonly summary = $derived(fill(this.t.page, { n: this.page(), pages: this.pages }));
	protected readonly previous = $derived({ ...this.base(), page: this.page() - 1 > 1 ? String(this.page() - 1) : null });
	protected readonly next = $derived({ ...this.base(), page: String(this.page() + 1) });
}
