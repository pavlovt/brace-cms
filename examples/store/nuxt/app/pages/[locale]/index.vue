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

<template lang="braceml">
	SiteShell locale={locale} alternates={sameIn('')} {
		section.hero > .container {
			h1 '{settings.tagline}'
			p '{settings.shippingNote}'
			NuxtLink.btn to={href(locale, 'shop')} '{t.home.shopAll}'
		}
		section.section.container {
			.section__head {
				h2 '{t.home.featured}'
				NuxtLink to={href(locale, 'shop')} '{t.home.shopAll}'
			}
			ul.grid data-testid=products {
				each data.featured as product (product.id) {
					ProductCard product={product} locale={locale}
				}
			}
		}
		section.section.container {
			.section__head {
				h2 '{t.home.latest}'
				NuxtLink to={href(locale, 'blog')} '{t.home.readAll}'
			}
			ul.grid.posts data-testid=posts {
				each data.posts as post (post.id) {
					PostCard post={post} locale={locale}
				}
			}
		}
	}
</template>
