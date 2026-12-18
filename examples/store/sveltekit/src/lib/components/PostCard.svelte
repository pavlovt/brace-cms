<script lang="ts">
	import { formatDate, href, mediaUrl, messages, type Locale, type Post } from '@store/shared';
	import { cmsUrl } from '#lib/cms.js';

	let { post, locale }: { post: Post; locale: Locale } = $props();
	const t = $derived(messages[locale]);
	const image = $derived(mediaUrl(cmsUrl(), post.cover));
</script>

<template lang="braceml">
  li class="card" {
    if image {
      img class="card__image" src={image} alt="" loading="lazy" width="400" height="210"
    }
    div class="card__body" {
      if post.publishedOn {
        span class="card__meta" '{formatDate(post.publishedOn, locale)}'
      }
      h3 class="card__title" {
        a href={href(locale, 'blog', post.slug)} '{post.title}'
      }
      p '{post.excerpt}'
      span class="card__meta" '{t.blog.more}'
    }
  }
</template>
