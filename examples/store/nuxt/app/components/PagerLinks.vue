<script setup lang="ts">
import { fill, messages, type Locale } from '@store/shared';

const props = defineProps<{ locale: Locale; page: number; total: number; limit: number; link: (page: number) => string }>();
const t = computed(() => messages[props.locale].pagination);
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.limit)));
</script>

<template>
	<nav v-if="pages > 1" class="pagination" :aria-label="t.label">
		<NuxtLink v-if="page > 1" class="btn btn--ghost btn--small" rel="prev" :to="link(page - 1)">{{ t.previous }}</NuxtLink>
		<span>{{ fill(t.page, { n: page, pages }) }}</span>
		<NuxtLink v-if="page < pages" class="btn btn--ghost btn--small" rel="next" :to="link(page + 1)">{{ t.next }}</NuxtLink>
	</nav>
</template>
