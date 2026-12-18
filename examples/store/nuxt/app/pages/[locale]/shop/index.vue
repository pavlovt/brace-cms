<script setup lang="ts">
import { href, isSort, messages, sorts, type Sort } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

const { data } = await useAsyncData(`shop:${route.fullPath}`, async () => {
	const api = useCms();
	const categories = await api.categories(locale);
	// each value of the query is checked against what the shop has; anything else is the default
	const category = categories.find((c) => c.id === first(route.query.category))?.id;
	const asked = first(route.query.sort);
	const sort: Sort = isSort(asked) ? asked : 'title';
	const n = Number(first(route.query.page));
	const page = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
	return { categories, category, sort, products: await api.products(locale, { category, sort, page }), settings: await api.settings(locale) };
});
const view = data.value!;

/** The shop's address with some of its choices changed. */
const link = (changes: { category?: string | null; page?: number }) => {
	const params = new URLSearchParams();
	const chosen = changes.category === undefined ? view.category : changes.category;
	if (chosen) params.set('category', chosen);
	if (view.sort !== 'title') params.set('sort', view.sort);
	if (changes.page && changes.page > 1) params.set('page', String(changes.page));
	const text = params.toString();
	return href(locale, 'shop') + (text ? `?${text}` : '');
};
const search = link({}).includes('?') ? link({}).slice(link({}).indexOf('?')) : '';
useSeo({ locale, siteName: view.settings.siteName, alternates: sameIn('shop', search), title: t.shop.title });
</script>

<template>
	<SiteShell :locale="locale" :alternates="sameIn('shop', search)" path="shop">
		<div class="page container">
			<h1>{{ t.shop.title }}</h1>
			<div class="filters">
				<nav :aria-label="t.shop.categories">
					<ul>
						<li><NuxtLink :to="link({ category: null })" :aria-current="!view.category ? 'true' : undefined">{{ t.shop.all }}</NuxtLink></li>
						<li v-for="c in view.categories" :key="c.id">
							<NuxtLink :to="link({ category: c.id })" :aria-current="view.category === c.id ? 'true' : undefined">{{ c.name }}</NuxtLink>
						</li>
					</ul>
				</nav>
				<!-- a plain GET form: it works before the page's script has loaded, and without it -->
				<form method="get" :action="href(locale, 'shop')">
					<input v-if="view.category" type="hidden" name="category" :value="view.category" />
					<label for="sort">{{ t.shop.sortBy }}</label>
					<select id="sort" name="sort" :value="view.sort">
						<option v-for="key in Object.keys(sorts) as Sort[]" :key="key" :value="key" :selected="key === view.sort">{{ t.shop.sort[key] }}</option>
					</select>
					<button class="btn btn--small" type="submit">{{ t.shop.sortBy }}</button>
				</form>
			</div>
			<template v-if="view.products.docs.length">
				<ul class="grid" data-testid="products">
					<ProductCard v-for="product in view.products.docs" :key="product.id" :product="product" :locale="locale" />
				</ul>
				<PagerLinks :locale="locale" :page="view.products.page" :total="view.products.total" :limit="view.products.limit" :link="(n: number) => link({ page: n })" />
			</template>
			<p v-else>{{ t.shop.none }}</p>
		</div>
	</SiteShell>
</template>
