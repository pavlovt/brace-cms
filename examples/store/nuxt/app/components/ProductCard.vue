<script setup lang="ts">
import { fill, formatMoney, href, mediaUrl, messages, priceRange, soldOut, type Locale, type Product } from '@store/shared';

const props = defineProps<{ product: Product; locale: Locale }>();
const t = computed(() => messages[props.locale]);
const range = computed(() => priceRange(props.product));
const price = computed(() => formatMoney(range.value.from, props.locale));
const image = computed(() => mediaUrl(usePublicCms(), props.product.image));
</script>

<template>
	<li class="card">
		<img v-if="image" class="card__image" :src="image" alt="" loading="lazy" width="400" height="300" />
		<div class="card__body">
			<span v-if="product.category" class="card__meta">{{ product.category.name }}</span>
			<h3 class="card__title"><NuxtLink :to="href(locale, 'shop', product.slug)">{{ product.title }}</NuxtLink></h3>
			<p class="card__meta">{{ product.summary }}</p>
			<p class="price">
				{{ range.varies ? fill(t.shop.from, { price }) : price }}
				<span v-if="soldOut(product)" class="tag tag--out">{{ t.shop.soldOut }}</span>
			</p>
		</div>
	</li>
</template>
