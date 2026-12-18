<script setup lang="ts">
import { formatDate, href, mediaUrl, messages, type Locale, type Post } from '@store/shared';

const props = defineProps<{ post: Post; locale: Locale }>();
const image = computed(() => mediaUrl(usePublicCms(), props.post.cover));
</script>

<template>
	<li class="card">
		<img v-if="image" class="card__image" :src="image" alt="" loading="lazy" width="400" height="210" />
		<div class="card__body">
			<span v-if="post.publishedOn" class="card__meta">{{ formatDate(post.publishedOn, locale) }}</span>
			<h3 class="card__title"><NuxtLink :to="href(locale, 'blog', post.slug)">{{ post.title }}</NuxtLink></h3>
			<p>{{ post.excerpt }}</p>
			<span class="card__meta">{{ messages[locale].blog.more }}</span>
		</div>
	</li>
</template>
