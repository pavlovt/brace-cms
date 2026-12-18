<script lang="ts">
	import Prose from '#lib/components/Prose.svelte';
	import Seo from '#lib/components/Seo.svelte';

	let { data } = $props();
	const page = $derived(data.page);
</script>

<template lang="braceml">
  Seo(
    title={page.seoTitle || page.title}
    description={page.seoDescription || page.summary}
    siteName={data.settings.siteName}
    locale={data.locale}
    alternates={data.alternates ?? undefined}
  )
  div class="page container narrow" {
    h1 '{page.title}'
    Prose value={page.body}
    if data.faqs.length {
      div class="faq" {
        each data.faqs as faq (faq.id) {
          details { summary '{faq.question}' p '{faq.answer}' }
        }
      }
    }
  }
</template>
