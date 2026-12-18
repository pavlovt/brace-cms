import { Directive, input } from '@angular/core';
import { $derived } from '@re-runes/angular';
import { href, type Locale, messages } from '@store/shared';

/** What every page has: the language, and its messages. */
@Directive()
export abstract class PageBase {
	readonly locale = input.required<Locale>();
	protected readonly t = $derived(messages[this.locale()]);
	protected path(...parts: string[]) {
		return href(this.locale(), ...parts);
	}
}
