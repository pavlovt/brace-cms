<script lang="ts">
	import { page } from '$app/state';
	import { href, locales, messages, type Locale } from '@store/shared';
	import { cart } from '#lib/cart.svelte.js';

	let { data, children } = $props();
	const locale = $derived(data.locale as Locale);
	const t = $derived(messages[locale]);

	// the same page in another language: the page says where it is, and the others are the same address
	const there = (to: Locale) =>
		page.data.alternates?.[to] ?? page.url.pathname.replace(/^\/[a-z]{2}/, `/${to}`) + page.url.search;
	const here = (path: string) => page.url.pathname === path || page.url.pathname.startsWith(`${path}/`);
</script>

<template lang="braceml">
  a class="skip" href="#content" '{t.skip}'
  header class="site-header" {
    div class="container site-header__inner" {
      a class="brand" href={href(locale)} '{data.settings.siteName}'
      nav aria-label={t.nav.menu} {
        ul class="nav" {
          li {
            a(
              href={href(locale, 'shop')}
              aria-current={here(href(locale, 'shop')) ? 'page' : undefined}
            ) '{t.nav.shop}'
          }
          li {
            a(
              href={href(locale, 'blog')}
              aria-current={here(href(locale, 'blog')) ? 'page' : undefined}
            ) '{t.nav.blog}'
          }
          each data.header as p (p.id) {
            li {
              a(
                href={href(locale, p.slug)}
                aria-current={here(href(locale, p.slug)) ? 'page' : undefined}
              ) '{p.title}'
            }
          }
          li {
            a(
              href={href(locale, 'contact')}
              aria-current={here(href(locale, 'contact')) ? 'page' : undefined}
            ) '{t.nav.contact}'
          }
        }
      }
      div class="tools" {
        a href={href(locale, 'search')} '{t.nav.search}'
        a href={href(locale, 'cart')} {
          '{t.nav.cart}'
          if cart.count > 0 {
            span class="badge" data-testid="cart-count" '{cart.count}'
          }
        }
        div class="lang" role="group" aria-label={t.language} {
          each locales as l (l) {
            a(
              href={there(l)}
              hreflang={l}
              lang={l}
              aria-current={l === locale ? 'true' : undefined}
              data-sveltekit-reload
            ) '{l.toUpperCase()}'
          }
        }
      }
    }
  }
  main id="content" {
    @render children()
  }
  footer class="site-footer" {
    div class="container site-footer__inner" {
      div {
        strong '{data.settings.siteName}'
        p '{data.settings.tagline}'
        p '{data.settings.shippingNote}'
        p class="sans" '{t.footer.rights}'
      }
      nav aria-label={t.footer.pages} {
        h2 '{t.footer.pages}'
        ul {
          each data.footer as p (p.id) {
            li {
              a href={href(locale, p.slug)} '{p.title}'
            }
          }
        }
      }
    }
  }
</template>
