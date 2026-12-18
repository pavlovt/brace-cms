<script lang="ts">
	import { href, messages } from '@store/shared';
	import PostCard from '#lib/components/PostCard.svelte';
	import ProductCard from '#lib/components/ProductCard.svelte';
	import Seo from '#lib/components/Seo.svelte';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);
</script>

<template lang="braceml">
  Seo(
    title={data.settings.tagline}
    description={data.settings.tagline}
    siteName={data.settings.siteName}
    locale={locale}
  )
  section class="hero" {
    div class="container" {
      h1 '{data.settings.tagline}'
      p '{data.settings.shippingNote}'
      a class="btn" href={href(locale, 'shop')} '{t.home.shopAll}'
    }
  }
  section class="section container" {
    div class="section__head" {
      h2 '{t.home.featured}'
      a href={href(locale, 'shop')} '{t.home.shopAll}'
    }
    ul class="grid" data-testid="products" {
      each data.featured as product (product.id) {
        ProductCard product={product} locale={locale}
      }
    }
  }
  section class="section container" {
    div class="section__head" {
      h2 '{t.home.latest}'
      a href={href(locale, 'blog')} '{t.home.readAll}'
    }
    ul class="grid posts" data-testid="posts" {
      each data.posts as post (post.id) {
        PostCard post={post} locale={locale}
      }
    }
  }
</template>
