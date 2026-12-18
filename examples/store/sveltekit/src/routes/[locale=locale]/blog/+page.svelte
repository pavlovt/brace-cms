<script lang="ts">
	import { href, messages } from '@store/shared';
	import Pagination from '#lib/components/Pagination.svelte';
	import PostCard from '#lib/components/PostCard.svelte';
	import Seo from '#lib/components/Seo.svelte';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);
</script>

<template lang="braceml">
  Seo title={t.blog.title} siteName={data.settings.siteName} locale={locale}
  div class="page container" {
    h1 '{t.blog.title}'
    if data.posts.docs.length {
      ul class="grid posts" data-testid="posts" {
        each data.posts.docs as post (post.id) {
          PostCard post={post} locale={locale}
        }
      }
      Pagination(
        locale={locale}
        page={data.posts.page}
        total={data.posts.total}
        limit={data.posts.limit}
        link={(n) => href(locale, 'blog') + (n > 1 ? `?page=${n}` : '')}
      )
    } else {
      p '{t.blog.none}'
    }
  }
</template>
