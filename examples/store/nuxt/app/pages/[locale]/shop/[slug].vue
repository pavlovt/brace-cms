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

<template lang="braceml">
	SiteShell locale={locale} alternates={alternates} path=shop {
		.page.container {
			nav.breadcrumb aria-label=Breadcrumb > NuxtLink to={href(locale, 'shop')} '{t.shop.back}'
			.product {
				if image {
					img.product__image src={image} alt={product.title} width=800 height=800
				}
				div {
					h1 '{product.title}'
					if product.category {
						p.card__meta '{product.category.name}'
					}
					p.product__price data-testid=price '{range.varies ? fill(t.shop.from, { price }) : price}'
					p.lead '{product.summary}'
					AddToCart product={product} locale={locale}
					ProseText value={product.description}
				}
			}
			if posts.length {
				section.section {
					h2 '{t.shop.related}'
					ul.grid.posts data-testid=posts {
						each posts as post (post.id) {
							PostCard post={post} locale={locale}
						}
					}
				}
			}
		}
	}
</template>
