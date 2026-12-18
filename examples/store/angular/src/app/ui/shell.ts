import { Component, computed, inject, input } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { href, locales, messages, type Locale } from '@store/shared';
import { CartService } from '../core/cart';
import { Seo } from '../core/seo';
import type { ShellData } from '../core/store';

/** The header and footer around every page. The page says where its translations are (through `Seo`). */
@Component({
	selector: 'app-shell',
	imports: [RouterLink, RouterOutlet],
	template: `
		<a class="skip" href="#content">{{ t().skip }}</a>
		<header class="site-header">
			<div class="container site-header__inner">
				<a class="brand" [routerLink]="path()">{{ shell().settings.siteName }}</a>
				<nav [attr.aria-label]="t().nav.menu">
					<ul class="nav">
						<li><a [routerLink]="path('shop')" [attr.aria-current]="current('shop')">{{ t().nav.shop }}</a></li>
						<li><a [routerLink]="path('blog')" [attr.aria-current]="current('blog')">{{ t().nav.blog }}</a></li>
						@for (p of shell().header; track p.id) {
							<li><a [routerLink]="path(p.slug)" [attr.aria-current]="current(p.slug)">{{ p.title }}</a></li>
						}
						<li><a [routerLink]="path('contact')" [attr.aria-current]="current('contact')">{{ t().nav.contact }}</a></li>
					</ul>
				</nav>
				<div class="tools">
					<a [routerLink]="path('search')">{{ t().nav.search }}</a>
					<a [routerLink]="path('cart')">
						{{ t().nav.cart }}
						@if (cart.count() > 0) {
							<span class="badge" data-testid="cart-count">{{ cart.count() }}</span>
						}
					</a>
					<div class="lang" role="group" [attr.aria-label]="t().language">
						@for (l of locales; track l) {
							<a
								[href]="alternate(l)"
								[attr.hreflang]="l"
								[attr.lang]="l"
								[attr.aria-current]="l === locale() ? 'true' : null"
								>{{ l.toUpperCase() }}</a
							>
						}
					</div>
				</div>
			</div>
		</header>
		<main id="content"><router-outlet /></main>
		<footer class="site-footer">
			<div class="container site-footer__inner">
				<div>
					<strong>{{ shell().settings.siteName }}</strong>
					<p>{{ shell().settings.tagline }}</p>
					<p>{{ shell().settings.shippingNote }}</p>
					<p class="sans">{{ t().footer.rights }}</p>
				</div>
				<nav [attr.aria-label]="t().footer.pages">
					<h2>{{ t().footer.pages }}</h2>
					<ul>
						@for (p of shell().footer; track p.id) {
							<li><a [routerLink]="path(p.slug)">{{ p.title }}</a></li>
						}
					</ul>
				</nav>
			</div>
		</footer>
	`,
})
export class Shell {
	readonly locale = input.required<Locale>();
	readonly shell = input.required<ShellData>();
	protected readonly cart = inject(CartService);
	private readonly seo = inject(Seo);
	protected readonly locales = locales;
	protected readonly t = computed(() => messages[this.locale()]);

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
