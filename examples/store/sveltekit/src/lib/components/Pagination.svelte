<script lang="ts">
	import { fill, messages, type Locale } from '@store/shared';

	let { locale, page, total, limit, link }: { locale: Locale; page: number; total: number; limit: number; link: (page: number) => string } =
		$props();
	const t = $derived(messages[locale].pagination);
	const pages = $derived(Math.max(1, Math.ceil(total / limit)));
</script>

<template lang="braceml">
  if pages > 1 {
    nav class="pagination" aria-label={t.label} {
      if page > 1 {
        a class="btn btn--ghost btn--small" rel="prev" href={link(page - 1)} '{t.previous}'
      }
      span '{fill(t.page, { n: page, pages })}'
      if page < pages {
        a class="btn btn--ghost btn--small" rel="next" href={link(page + 1)} '{t.next}'
      }
    }
  }
</template>
