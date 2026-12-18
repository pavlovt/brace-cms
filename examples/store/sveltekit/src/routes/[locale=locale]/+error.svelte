<script lang="ts">
	import { page } from '$app/state';
	import { href, messages, type Locale } from '@store/shared';

	const locale = $derived(page.params.locale as Locale);
	const t = $derived(messages[locale]);
</script>

<template lang="braceml">
  div class="page container" {
    h1 '{page.status === 404 ? t.notFound.title : t.error.title}'
    p '{page.status === 404 ? t.notFound.text : t.error.text}'
    p {
      a class="btn" href={href(locale)} '{t.notFound.home}'
    }
  }
</template>
