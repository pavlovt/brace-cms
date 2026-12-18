<script setup lang="ts">
import { $derived } from '@re-runes/vue';
import { formatDate, href, mediaUrl, messages, type Locale, type Post } from '@store/shared';

const props = defineProps<{ post: Post; locale: Locale }>();
const image = $derived(mediaUrl(usePublicCms(), props.post.cover));
</script>

<template lang="braceml">
	li.card {
		if image {
			img.card__image src={image} alt='' loading=lazy width=400 height=210
		}
		.card__body {
			if post.publishedOn {
				span.card__meta '{formatDate(post.publishedOn, locale)}'
			}
			h3.card__title > NuxtLink to={href(locale, 'blog', post.slug)} '{post.title}'
			p '{post.excerpt}'
			span.card__meta '{messages[locale].blog.more}'
		}
	}
</template>
