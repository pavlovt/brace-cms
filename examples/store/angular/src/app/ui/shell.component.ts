import { Component, inject, input } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { $derived } from '@re-runes/angular';
import { cartCount, href, type Locale, locales, messages } from '@store/shared';
import { cart } from '../core/cart.rune';
import { Seo } from '../core/seo';
import type { ShellData } from '../core/store';

/** The header and footer around every page. The page says where its translations are (through `Seo`). */
@Component({
	selector: 'app-shell',
	imports: [RouterLink, RouterOutlet],
	templateUrl: './shell.component.html',
})
export class Shell {
	readonly locale = input.required<Locale>();
	readonly shell = input.required<ShellData>();
	private readonly seo = inject(Seo);
	protected readonly locales = locales;
	protected readonly t = $derived(messages[this.locale()]);
	protected readonly count = $derived(cartCount(cart.lines));

	protected path(...parts: string[]) {
		return href(this.locale(), ...parts);
	}
	protected current(section: string) {
		const here = this.seo.section();
		return here === section || here?.startsWith(`${section}/`) ? 'page' : null;
	}
	protected alternate(l: Locale) {
		return this.seo.alternates()?.[l] ?? `/${l}`;
	}
}
