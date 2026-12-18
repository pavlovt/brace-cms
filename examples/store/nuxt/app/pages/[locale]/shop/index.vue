<script setup lang="ts">
import { $derived, $effect, $state } from '@re-runes/vue';
import { resource, type ResourceDehydrated } from '@re-runes/vue/reactivity';
import { href, isSort, type List, messages, type Product, sorts, type Sort } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const api = useCms();
const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

const { data } = await useAsyncData(`shop-head:${locale}`, async () => ({
	categories: await api.categories(locale),
	settings: await api.settings(locale),
}));
const { categories, settings } = data.value!;

/** What the address asks for. Each value is checked against what the shop has; anything else is the default. */
function read(query: typeof route.query) {
	const category = categories.find((c) => c.id === first(query.category))?.id;
	const asked = first(query.sort);
	const sort: Sort = isSort(asked) ? asked : 'title';
	const n = Number(first(query.page));
	const page = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
	return { category, sort, page };
}

// The page stays when the filter changes: the address is followed, and the list is the resource's.
const view = $state(read(route.query));
$effect(() => {
	if (route.path === href(locale, 'shop')) Object.assign(view, read(route.query));
});

// The server fetches the first list and sends it with the page; the browser starts from it, without asking again.
// Each filter, sort and page it has seen is kept, so going back shows it at once.
const carried = useState<ResourceDehydrated<List<Product>> | undefined>(`shop-list:${locale}`, () => undefined);
const hydrate = carried.value;
carried.value = undefined;
const products = resource(
	() => ({ category: view.category, sort: view.sort, page: view.page }),
	(params) => api.products(locale, params),
	{ hydrate, keepPrevious: true, staleTime: 60_000, name: 'products' },
);
if (import.meta.server) {
	await products.load();
	carried.value = products.dehydrate();
}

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
const search = $derived(link({ page: view.page }).includes('?') ? link({ page: view.page }).slice(link({ page: view.page }).indexOf('?')) : '');
const alternates = $derived(sameIn('shop', search));
useSeo(() => ({ locale, siteName: settings.siteName, alternates, title: t.shop.title }));
const sortKeys = Object.keys(sorts) as Sort[];
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={alternates} path=shop {
		.page.container {
			h1 '{t.shop.title}'
			.filters {
				nav aria-label={t.shop.categories} > ul {
					li > NuxtLink to={link({ category: null })} aria-current={!view.category ? 'true' : undefined} '{t.shop.all}'
					each categories as c (c.id) {
						li > NuxtLink to={link({ category: c.id })} aria-current={view.category === c.id ? 'true' : undefined} '{c.name}'
					}
				}
				// a plain GET form: it works before the page's script has loaded, and without it
				form method=get action={href(locale, 'shop')} {
					if view.category {
						input type=hidden name=category value={view.category}
					}
					label for=sort '{t.shop.sortBy}'
					select#sort name=sort {
						each sortKeys as key (key) {
							option value={key} selected={key === view.sort} '{t.shop.sort[key]}'
						}
					}
					button.btn.btn--small type=submit '{t.shop.sortBy}'
				}
			}
			if products.current?.docs.length {
				ul.grid data-testid=products {
					each products.current.docs as product (product.id) {
						ProductCard product={product} locale={locale}
					}
				}
				PagerLinks locale={locale} page={products.current.page} total={products.current.total} limit={products.current.limit} link={(n) => link({ page: n })}
			} else if products.current {
				p '{t.shop.none}'
			}
		}
	}
</template>
