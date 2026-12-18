<script setup lang="ts">
import { fill, href, messages } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const q = String(Array.isArray(route.query.q) ? route.query.q[0] : (route.query.q ?? '')).trim().slice(0, 100);
const { data } = await useAsyncData(`search:${locale}:${q}`, async () => {
	const api = useCms();
	const [results, settings] = await Promise.all([api.search(locale, q), api.settings(locale)]);
	return { results, settings };
});
const { results, settings } = data.value!;
const found = results.products.length + results.posts.length;
const alternates = sameIn('search', q ? `?q=${encodeURIComponent(q)}` : '');
useSeo({ locale, siteName: settings.siteName, alternates, title: t.search.title });
</script>

<template>
	<SiteShell :locale="locale" :alternates="alternates">
		<div class="page container">
			<h1>{{ t.search.title }}</h1>
			<form class="search" method="get" :action="href(locale, 'search')" role="search">
				<label class="visually-hidden" for="q">{{ t.search.label }}</label>
				<input id="q" name="q" type="search" :value="q" :placeholder="t.search.placeholder" />
				<button class="btn" type="submit">{{ t.search.button }}</button>
			</form>
			<template v-if="q">
				<p v-if="found === 0" class="notice">{{ fill(t.search.none, { q }) }}</p>
				<template v-else>
					<p class="lead">{{ fill(t.search.results, { n: found, q }) }}</p>
					<template v-if="results.products.length">
						<h2>{{ t.search.products }}</h2>
						<ul class="grid" data-testid="products">
							<ProductCard v-for="product in results.products" :key="product.id" :product="product" :locale="locale" />
						</ul>
					</template>
					<template v-if="results.posts.length">
						<h2>{{ t.search.posts }}</h2>
						<ul class="grid posts" data-testid="posts">
							<PostCard v-for="post in results.posts" :key="post.id" :post="post" :locale="locale" />
						</ul>
					</template>
				</template>
			</template>
		</div>
	</SiteShell>
</template>
