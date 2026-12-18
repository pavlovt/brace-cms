<script setup lang="ts">
import { href, messages } from '@store/shared';

const locale = useLocale();
const t = messages[locale];
const { data } = await useAsyncData(`home:${locale}`, async () => {
	const api = useCms();
	const [settings, featured, posts] = await Promise.all([
		api.settings(locale),
		api.products(locale, { featured: true, limit: 5 }),
		api.posts(locale, { limit: 3 }),
	]);
	return { settings, featured: featured.docs, posts: posts.docs };
});
const settings = data.value!.settings;
useSeo({ locale, siteName: settings.siteName, alternates: sameIn(''), title: settings.tagline, description: settings.tagline });
</script>

<template>
	<SiteShell :locale="locale" :alternates="sameIn('')">
		<section class="hero">
			<div class="container">
				<h1>{{ settings.tagline }}</h1>
				<p>{{ settings.shippingNote }}</p>
				<NuxtLink class="btn" :to="href(locale, 'shop')">{{ t.home.shopAll }}</NuxtLink>
			</div>
		</section>
		<section class="section container">
			<div class="section__head">
				<h2>{{ t.home.featured }}</h2>
				<NuxtLink :to="href(locale, 'shop')">{{ t.home.shopAll }}</NuxtLink>
			</div>
			<ul class="grid" data-testid="products">
				<ProductCard v-for="product in data!.featured" :key="product.id" :product="product" :locale="locale" />
			</ul>
		</section>
		<section class="section container">
			<div class="section__head">
				<h2>{{ t.home.latest }}</h2>
				<NuxtLink :to="href(locale, 'blog')">{{ t.home.readAll }}</NuxtLink>
			</div>
			<ul class="grid posts" data-testid="posts">
				<PostCard v-for="post in data!.posts" :key="post.id" :post="post" :locale="locale" />
			</ul>
		</section>
	</SiteShell>
</template>
