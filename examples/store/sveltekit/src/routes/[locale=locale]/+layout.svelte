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

<a class="skip" href="#content">{t.skip}</a>
<header class="site-header">
	<div class="container site-header__inner">
		<a class="brand" href={href(locale)}>{data.settings.siteName}</a>
		<nav aria-label={t.nav.menu}>
			<ul class="nav">
				<li><a href={href(locale, 'shop')} aria-current={here(href(locale, 'shop')) ? 'page' : undefined}>{t.nav.shop}</a></li>
				<li><a href={href(locale, 'blog')} aria-current={here(href(locale, 'blog')) ? 'page' : undefined}>{t.nav.blog}</a></li>
				{#each data.header as p (p.id)}
					<li><a href={href(locale, p.slug)} aria-current={here(href(locale, p.slug)) ? 'page' : undefined}>{p.title}</a></li>
				{/each}
				<li><a href={href(locale, 'contact')} aria-current={here(href(locale, 'contact')) ? 'page' : undefined}>{t.nav.contact}</a></li>
			</ul>
		</nav>
		<div class="tools">
			<a href={href(locale, 'search')}>{t.nav.search}</a>
			<a href={href(locale, 'cart')}>
				{t.nav.cart}{#if cart.count > 0}<span class="badge" data-testid="cart-count">{cart.count}</span>{/if}
			</a>
			<div class="lang" role="group" aria-label={t.language}>
				{#each locales as l (l)}
					<a href={there(l)} hreflang={l} lang={l} aria-current={l === locale ? 'true' : undefined} data-sveltekit-reload>{l.toUpperCase()}</a>
				{/each}
			</div>
		</div>
	</div>
</header>

<main id="content">
	{@render children()}
</main>

<footer class="site-footer">
	<div class="container site-footer__inner">
		<div>
			<strong>{data.settings.siteName}</strong>
			<p>{data.settings.tagline}</p>
			<p>{data.settings.shippingNote}</p>
			<p class="sans">{t.footer.rights}</p>
		</div>
		<nav aria-label={t.footer.pages}>
			<h2>{t.footer.pages}</h2>
			<ul>
				{#each data.footer as p (p.id)}
					<li><a href={href(locale, p.slug)}>{p.title}</a></li>
				{/each}
			</ul>
		</nav>
	</div>
</footer>
