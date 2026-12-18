<script setup lang="ts">
import { fill, formatDate, href, mediaUrl, messages } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const slug = String(route.params.slug);

const { data } = await useAsyncData(`post:${locale}:${slug}`, async () => {
	const api = useCms();
	const post = await api.post(locale, slug);
	if (!post) return null;
	const [slugs, settings] = await Promise.all([api.postSlugs(post.id), api.settings(locale)]);
	return { post, slugs, settings };
});
if (!data.value) throw createError({ statusCode: 404, fatal: true });
const { post, slugs, settings } = data.value;
const alternates = slugs ? { en: `/en/blog/${slugs.en}`, es: `/es/blog/${slugs.es}` } : sameIn(`blog/${slug}`);
const cover = mediaUrl(usePublicCms(), post.cover);
useSeo({ locale, siteName: settings.siteName, alternates, title: post.seoTitle || post.title, description: post.seoDescription || post.excerpt });
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={alternates} path=blog {
		article.page.container.narrow {
			nav.breadcrumb aria-label=Breadcrumb > NuxtLink to={href(locale, 'blog')} '{t.blog.back}'
			h1 '{post.title}'
			p.post__meta {
				if post.author {
					'{fill(t.blog.by, { name: post.author.name })} · '
				}
				if post.publishedOn {
					'{formatDate(post.publishedOn, locale)}'
				}
			}
			if cover {
				img.post__cover src={cover} alt='' width=1200 height=630
			}
			ProseText value={post.body}
		}
		if post.products?.length {
			section.section.container {
				h2 '{t.blog.products}'
				ul.grid data-testid=products {
					each post.products as product (product.id) {
						ProductCard product={product} locale={locale}
					}
				}
			}
		}
	}
</template>
