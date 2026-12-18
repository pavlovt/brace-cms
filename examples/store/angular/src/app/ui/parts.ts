import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { fill, href, messages, richTextHtml, type Locale, type RichText } from '@store/shared';

/** Text from the CMS. `richTextHtml` escapes all text and knows only a few tags; Angular sanitizes the result again. */
@Component({
	selector: 'app-prose',
	template: `<div class="prose" [innerHTML]="html()"></div>`,
})
export class Prose {
	readonly value = input<RichText | undefined>();
	protected readonly html = computed(() => richTextHtml(this.value()));
}

/** Previous and next links of a list, for a page of the list at `path` with the query `base`. */
@Component({
	selector: 'app-pager',
	imports: [RouterLink],
	template: `
		@if (pages() > 1) {
			<nav class="pagination" [attr.aria-label]="t().label">
				@if (page() > 1) {
					<a class="btn btn--ghost btn--small" rel="prev" [routerLink]="path()" [queryParams]="previous()">{{ t().previous }}</a>
				}
				<span>{{ summary() }}</span>
				@if (page() < pages()) {
					<a class="btn btn--ghost btn--small" rel="next" [routerLink]="path()" [queryParams]="next()">{{ t().next }}</a>
				}
			</nav>
		}
	`,
})
export class Pager {
	readonly locale = input.required<Locale>();
	readonly path = input.required<string>();
	readonly base = input<Record<string, string>>({});
	readonly page = input.required<number>();
	readonly total = input.required<number>();
	readonly limit = input.required<number>();
	protected readonly t = computed(() => messages[this.locale()].pagination);
	protected readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / this.limit())));
	protected readonly summary = computed(() => fill(this.t().page, { n: this.page(), pages: this.pages() }));
	private query(n: number) {
		return { ...this.base(), page: n > 1 ? String(n) : null };
	}
	protected readonly previous = computed(() => this.query(this.page() - 1));
	protected readonly next = computed(() => this.query(this.page() + 1));
}

@Component({
	selector: 'app-not-found',
	template: `
		<div class="page container">
			<h1>{{ t().notFound.title }}</h1>
			<p>{{ t().notFound.text }}</p>
			<p><a class="btn" [href]="home()">{{ t().notFound.home }}</a></p>
		</div>
	`,
})
export class NotFound {
	readonly locale = input.required<Locale>();
	protected readonly t = computed(() => messages[this.locale()]);
	protected readonly home = computed(() => href(this.locale()));
}
