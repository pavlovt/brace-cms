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

<template lang="braceml">
	SiteShell locale={locale} alternates={alternates} {
		.page.container {
			h1 '{t.search.title}'
			form.search method=get action={href(locale, 'search')} role=search {
				label.visually-hidden for=q '{t.search.label}'
				input#q name=q type=search value={q} placeholder={t.search.placeholder}
				button.btn type=submit '{t.search.button}'
			}
			if q {
				if found === 0 {
					p.notice '{fill(t.search.none, { q })}'
				} else {
					p.lead '{fill(t.search.results, { n: found, q })}'
					if results.products.length {
						h2 '{t.search.products}'
						ul.grid data-testid=products {
							each results.products as product (product.id) {
								ProductCard product={product} locale={locale}
							}
						}
					}
					if results.posts.length {
						h2 '{t.search.posts}'
						ul.grid.posts data-testid=posts {
							each results.posts as post (post.id) {
								PostCard post={post} locale={locale}
							}
						}
					}
				}
			}
		}
	}
</template>
