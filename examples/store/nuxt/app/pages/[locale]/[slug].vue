<script setup lang="ts">
const route = useRoute();
const locale = useLocale();
const slug = String(route.params.slug);

const { data } = await useAsyncData(`page:${locale}:${slug}`, async () => {
	const api = useCms();
	const page = await api.page(locale, slug);
	if (!page) return null;
	const [slugs, faqs, settings] = await Promise.all([
		api.pageSlugs(page.id),
		page.template === 'faq' ? api.faqs(locale) : [],
		api.settings(locale),
	]);
	return { page, slugs, faqs, settings };
});
if (!data.value) throw createError({ statusCode: 404, fatal: true });
const { page, slugs, faqs, settings } = data.value;
const alternates = slugs ? { en: `/en/${slugs.en}`, es: `/es/${slugs.es}` } : sameIn(slug);
useSeo({ locale, siteName: settings.siteName, alternates, title: page.seoTitle || page.title, description: page.seoDescription || page.summary });
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={alternates} path={page.slug} {
		.page.container.narrow {
			h1 '{page.title}'
			ProseText value={page.body}
			if faqs.length {
				.faq {
					each faqs as faq (faq.id) {
						details {
							summary '{faq.question}'
							p '{faq.answer}'
						}
					}
				}
			}
		}
	}
</template>
