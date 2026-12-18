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

<template>
	<SiteShell :locale="locale" :alternates="alternates" :path="page.slug">
		<div class="page container narrow">
			<h1>{{ page.title }}</h1>
			<ProseText :value="page.body" />
			<div v-if="faqs.length" class="faq">
				<details v-for="faq in faqs" :key="faq.id">
					<summary>{{ faq.question }}</summary>
					<p>{{ faq.answer }}</p>
				</details>
			</div>
		</div>
	</SiteShell>
</template>
