import { DOCUMENT } from '@angular/common';
import { inject, Injectable, RESPONSE_INIT, signal } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { locales, pageTitle, type Locale } from '@store/shared';
import { STORE_CONFIG } from './config';

/** The `<head>` of a page: title, description, canonical and the links to its translations; the language of `<html>`. */
@Injectable({ providedIn: 'root' })
export class Seo {
	private readonly title = inject(Title);
	private readonly meta = inject(Meta);
	private readonly document = inject(DOCUMENT);
	private readonly site = inject(STORE_CONFIG).siteUrl;
	private readonly response = inject(RESPONSE_INIT, { optional: true });

	/** Where the current page is in each language, for the language switcher of the shell. */
	readonly alternates = signal<Record<Locale, string> | null>(null);
	/** The first part of the page's address after the language, to mark its link in the menu. */
	readonly section = signal<string | undefined>(undefined);

	set(opts: {
		locale: Locale;
		siteName: string;
		alternates: Record<Locale, string>;
		section?: string;
		title?: string;
		description?: string;
	}) {
		this.alternates.set(opts.alternates);
		this.section.set(opts.section);
		const path = (l: Locale) => this.site + opts.alternates[l].split('?')[0];
		this.document.documentElement.lang = opts.locale;
		this.title.setTitle(pageTitle(opts.title, opts.siteName));
		if (opts.description) this.meta.updateTag({ name: 'description', content: opts.description });
		else this.meta.removeTag('name="description"');
		for (const old of Array.from(this.document.head.querySelectorAll('link[data-seo]'))) old.remove();
		const add = (rel: string, href: string, hreflang?: string) => {
			const link = this.document.createElement('link');
			link.setAttribute('rel', rel);
			link.setAttribute('href', href);
			if (hreflang) link.setAttribute('hreflang', hreflang);
			link.setAttribute('data-seo', '');
			this.document.head.appendChild(link);
		};
		add('canonical', path(opts.locale));
		for (const l of locales) add('alternate', path(l), l);
		add('alternate', path('en'), 'x-default');
	}

	/** The page is "not found": the answer to the request says so. */
	notFound() {
		if (this.response) this.response.status = 404;
	}
}

/** The same address in every language, for a page whose address differs only by the language. */
export const sameIn = (path: string, search = ''): Record<Locale, string> =>
	Object.fromEntries(locales.map((l) => [l, `/${l}${path ? `/${path}` : ''}${search}`])) as Record<Locale, string>;
