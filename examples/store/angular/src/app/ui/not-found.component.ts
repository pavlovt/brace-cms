import { Component, input } from '@angular/core';
import { $derived } from '@re-runes/angular';
import { href, type Locale, messages } from '@store/shared';

@Component({
	selector: 'app-not-found',
	templateUrl: './not-found.component.html',
})
export class NotFound {
	readonly locale = input.required<Locale>();
	protected readonly t = $derived(messages[this.locale()]);
	protected readonly home = $derived(href(this.locale()));
}
