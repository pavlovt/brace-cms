<script setup lang="ts">
import { $derived } from '@re-runes/vue';
import { fill, messages, type Locale } from '@store/shared';

const props = defineProps<{ locale: Locale; page: number; total: number; limit: number; link: (page: number) => string }>();
const t = $derived(messages[props.locale].pagination);
const pages = $derived(Math.max(1, Math.ceil(props.total / props.limit)));
</script>

<template lang="braceml">
	if pages > 1 {
		nav.pagination aria-label={t.label} {
			if page > 1 {
				NuxtLink.btn.btn--ghost.btn--small rel=prev to={link(page - 1)} '{t.previous}'
			}
			span '{fill(t.page, { n: page, pages })}'
			if page < pages {
				NuxtLink.btn.btn--ghost.btn--small rel=next to={link(page + 1)} '{t.next}'
			}
		}
	}
</template>
