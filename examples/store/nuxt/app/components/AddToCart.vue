<script setup lang="ts">
import { fill, mediaUrl, messages, soldOut, stockOf, type Locale, type Product } from '@store/shared';

const props = defineProps<{ product: Product; locale: Locale }>();
const t = computed(() => messages[props.locale]);
const cart = useCart();
const variants = computed(() => props.product.variants ?? []);

// starts on the first size that can be bought
const variant = ref(variants.value.find((v) => v.stock !== 0)?.name ?? '');
const quantity = ref(1);
const added = ref(false);

const left = computed(() => stockOf(props.product, variant.value || undefined));
const unavailable = computed(() => soldOut(props.product) || left.value === 0);
const unit = computed(() => variants.value.find((v) => v.name === variant.value)?.price ?? props.product.price);

function add() {
	cart.add(
		{
			product: props.product.id,
			...(variant.value ? { variant: variant.value } : {}),
			title: props.product.title,
			slug: props.product.slug,
			unit: unit.value,
			image: mediaUrl(usePublicCms(), props.product.image),
		},
		quantity.value,
	);
	added.value = true;
}
</script>

<template>
	<form @submit.prevent="add">
		<div v-if="variants.length" class="field">
			<label for="variant">{{ t.shop.option }}</label>
			<select id="variant" v-model="variant" name="variant" @change="added = false">
				<option v-for="v in variants" :key="v.name" :value="v.name" :disabled="v.stock === 0">
					{{ v.name }}{{ v.stock === 0 ? ` – ${t.shop.soldOut}` : '' }}
				</option>
			</select>
		</div>
		<div class="row">
			<div class="field">
				<label for="quantity">{{ t.shop.quantity }}</label>
				<input id="quantity" v-model.number="quantity" type="number" min="1" :max="left ?? 99" />
			</div>
			<button class="btn" type="submit" :disabled="unavailable">{{ unavailable ? t.shop.soldOut : t.shop.add }}</button>
		</div>
		<p v-if="left !== null && left > 0 && left <= 5" class="card__meta">{{ fill(t.shop.lowStock, { n: left }) }}</p>
		<p class="notice notice--ok" role="status" :hidden="!added">{{ added ? t.shop.added : '' }}</p>
	</form>
</template>
