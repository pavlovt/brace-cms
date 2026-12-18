<script lang="ts">
	import { formatMoney, fill, href, mediaUrl, messages, priceRange, soldOut, type Locale, type Product } from '@store/shared';
	import { cmsUrl } from '#lib/cms.js';

	let { product, locale }: { product: Product; locale: Locale } = $props();
	const t = $derived(messages[locale]);
	const range = $derived(priceRange(product));
	const image = $derived(mediaUrl(cmsUrl(), product.image));
</script>

<template lang="braceml">
  li class="card" {
    if image {
      img class="card__image" src={image} alt="" loading="lazy" width="400" height="300"
    }
    div class="card__body" {
      if product.category {
        span class="card__meta" '{product.category.name}'
      }
      h3 class="card__title" {
        a href={href(locale, 'shop', product.slug)} '{product.title}'
      }
      p class="card__meta" '{product.summary}'
      p class="price" {
        '{range.varies ? fill(t.shop.from, { price: formatMoney(range.from, locale) }) : formatMoney(range.from, locale)} '
        if soldOut(product) {
          span class="tag tag--out" '{t.shop.soldOut}'
        }
      }
    }
  }
</template>
