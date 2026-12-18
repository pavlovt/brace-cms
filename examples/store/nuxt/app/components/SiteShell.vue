<script setup lang="ts">
import { cartCount, href, locales, messages, type Locale } from '@store/shared';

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
const t = computed(() => messages[props.locale]);
const cart = useCart();
const count = computed(() => cartCount(cart.lines.value));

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

<template>
	<template v-if="data">
		<a class="skip" href="#content">{{ t.skip }}</a>
		<header class="site-header">
			<div class="container site-header__inner">
				<NuxtLink class="brand" :to="href(locale)">{{ data.settings.siteName }}</NuxtLink>
				<nav :aria-label="t.nav.menu">
					<ul class="nav">
						<li><NuxtLink :to="href(locale, 'shop')" :aria-current="current('shop')">{{ t.nav.shop }}</NuxtLink></li>
						<li><NuxtLink :to="href(locale, 'blog')" :aria-current="current('blog')">{{ t.nav.blog }}</NuxtLink></li>
						<li v-for="p in data.header" :key="p.id">
							<NuxtLink :to="href(locale, p.slug)" :aria-current="current(p.slug)">{{ p.title }}</NuxtLink>
						</li>
						<li><NuxtLink :to="href(locale, 'contact')" :aria-current="current('contact')">{{ t.nav.contact }}</NuxtLink></li>
					</ul>
				</nav>
				<div class="tools">
					<NuxtLink :to="href(locale, 'search')">{{ t.nav.search }}</NuxtLink>
					<NuxtLink :to="href(locale, 'cart')">
						{{ t.nav.cart }}<span v-if="count > 0" class="badge" data-testid="cart-count">{{ count }}</span>
					</NuxtLink>
					<div class="lang" role="group" :aria-label="t.language">
						<a
							v-for="l in locales"
							:key="l"
							:href="alternates[l]"
							:hreflang="l"
							:lang="l"
							:aria-current="l === locale ? 'true' : undefined"
							>{{ l.toUpperCase() }}</a
						>
					</div>
				</div>
			</div>
		</header>
		<main id="content"><slot /></main>
		<footer class="site-footer">
			<div class="container site-footer__inner">
				<div>
					<strong>{{ data.settings.siteName }}</strong>
					<p>{{ data.settings.tagline }}</p>
					<p>{{ data.settings.shippingNote }}</p>
					<p class="sans">{{ t.footer.rights }}</p>
				</div>
				<nav :aria-label="t.footer.pages">
					<h2>{{ t.footer.pages }}</h2>
					<ul>
						<li v-for="p in data.footer" :key="p.id"><NuxtLink :to="href(locale, p.slug)">{{ p.title }}</NuxtLink></li>
					</ul>
				</nav>
			</div>
		</footer>
	</template>
</template>
