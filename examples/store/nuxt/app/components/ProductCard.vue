<script setup lang="ts">
import { $derived } from '@re-runes/vue';
import { fill, formatMoney, href, mediaUrl, messages, priceRange, soldOut, type Locale, type Product } from '@store/shared';

const props = defineProps<{ product: Product; locale: Locale }>();
const t = $derived(messages[props.locale]);
const range = $derived(priceRange(props.product));
const price = $derived(formatMoney(range.from, props.locale));
const image = $derived(mediaUrl(usePublicCms(), props.product.image));
</script>

<template lang="braceml">
	li.card {
		if image {
			img.card__image src={image} alt='' loading=lazy width=400 height=300
		}
		.card__body {
			if product.category {
				span.card__meta '{product.category.name}'
			}
			h3.card__title > NuxtLink to={href(locale, 'shop', product.slug)} '{product.title}'
			p.card__meta '{product.summary}'
			p.price {
				'{range.varies ? fill(t.shop.from, { price }) : price}'
				if soldOut(product) {
					span.tag.tag--out '{t.shop.soldOut}'
				}
			}
		}
	}
</template>
