<script setup lang="ts">
import { fill, formatMoney, href, mediaUrl, messages, priceRange } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const slug = String(route.params.slug);

const { data } = await useAsyncData(`product:${locale}:${slug}`, async () => {
	const api = useCms();
	const product = await api.product(locale, slug);
	if (!product) return null;
	const [slugs, posts, settings] = await Promise.all([api.productSlugs(product.id), api.postsAbout(locale, product.id), api.settings(locale)]);
	return { product, posts, settings, slugs };
});
if (!data.value) throw createError({ statusCode: 404, fatal: true });
const { product, posts, settings, slugs } = data.value;
const alternates = slugs ? { en: `/en/shop/${slugs.en}`, es: `/es/shop/${slugs.es}` } : sameIn(`shop/${slug}`);
const range = priceRange(product);
const price = formatMoney(range.from, locale);
const image = mediaUrl(usePublicCms(), product.image);
useSeo({ locale, siteName: settings.siteName, alternates, title: product.seoTitle || product.title, description: product.seoDescription || product.summary });
</script>

<template>
	<SiteShell :locale="locale" :alternates="alternates" path="shop">
		<div class="page container">
			<nav class="breadcrumb" aria-label="Breadcrumb"><NuxtLink :to="href(locale, 'shop')">{{ t.shop.back }}</NuxtLink></nav>
			<div class="product">
				<img v-if="image" class="product__image" :src="image" :alt="product.title" width="800" height="800" />
				<div>
					<h1>{{ product.title }}</h1>
					<p v-if="product.category" class="card__meta">{{ product.category.name }}</p>
					<p class="product__price" data-testid="price">{{ range.varies ? fill(t.shop.from, { price }) : price }}</p>
					<p class="lead">{{ product.summary }}</p>
					<AddToCart :product="product" :locale="locale" />
					<ProseText :value="product.description" />
				</div>
			</div>
			<section v-if="posts.length" class="section">
				<h2>{{ t.shop.related }}</h2>
				<ul class="grid posts" data-testid="posts">
					<PostCard v-for="post in posts" :key="post.id" :post="post" :locale="locale" />
				</ul>
			</section>
		</div>
	</SiteShell>
</template>
