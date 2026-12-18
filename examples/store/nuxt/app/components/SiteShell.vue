<script setup lang="ts">
import { $derived } from '@re-runes/vue';
import { href, locales, messages, type Locale } from '@store/shared';
import { cart } from '~/lib/cart.rune';

/**
 * The header and footer around a page. A page says where its translations are (`alternates`), which a layout
 * could not know when it is drawn, so each page wraps itself in this.
 */
const props = defineProps<{
	locale: Locale;
	alternates: Record<Locale, string>;
	/** The first part of the page's address after the language, to mark the menu link of the section it is in. */
	path?: string;
}>();
const t = $derived(messages[props.locale]);
const count = $derived(cart.lines.reduce((n, line) => n + line.quantity, 0));

const { data } = await useAsyncData(
	() => `shell:${props.locale}`,
	async () => {
		const api = useCms();
		const [settings, pages] = await Promise.all([api.settings(props.locale), api.pages(props.locale)]);
		return { settings, header: pages.filter((p) => p.menu === 'header'), footer: pages.filter((p) => p.menu === 'footer') };
	},
);
const current = (target: string) => (props.path === target || props.path?.startsWith(`${target}/`) ? 'page' : undefined);
</script>

<template lang="braceml">
	if data {
		a.skip href="#content" '{t.skip}'
		header.site-header > .container.site-header__inner {
			NuxtLink.brand to={href(locale)} '{data.settings.siteName}'
			nav aria-label={t.nav.menu} > ul.nav {
				li > NuxtLink to={href(locale, 'shop')} aria-current={current('shop')} '{t.nav.shop}'
				li > NuxtLink to={href(locale, 'blog')} aria-current={current('blog')} '{t.nav.blog}'
				each data.header as p (p.id) {
					li > NuxtLink to={href(locale, p.slug)} aria-current={current(p.slug)} '{p.title}'
				}
				li > NuxtLink to={href(locale, 'contact')} aria-current={current('contact')} '{t.nav.contact}'
			}
			.tools {
				NuxtLink to={href(locale, 'search')} '{t.nav.search}'
				NuxtLink to={href(locale, 'cart')} {
					'{t.nav.cart}'
					if count > 0 {
						span.badge data-testid=cart-count '{count}'
					}
				}
				.lang role=group aria-label={t.language} {
					each locales as l (l) {
						a href={alternates[l]} hreflang={l} lang={l} aria-current={l === locale ? 'true' : undefined} '{l.toUpperCase()}'
					}
				}
			}
		}
		main#content { @render children() }
		footer.site-footer > .container.site-footer__inner {
			div {
				strong '{data.settings.siteName}'
				p '{data.settings.tagline}'
				p '{data.settings.shippingNote}'
				p.sans '{t.footer.rights}'
			}
			nav aria-label={t.footer.pages} {
				h2 '{t.footer.pages}'
				ul {
					each data.footer as p (p.id) {
						li > NuxtLink to={href(locale, p.slug)} '{p.title}'
					}
				}
			}
		}
	}
</template>
