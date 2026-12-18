<script setup lang="ts">
import { $derived, $state } from '@re-runes/vue';
import { fill, mediaUrl, messages, soldOut, stockOf, type Locale, type Product } from '@store/shared';
import { cart } from '~/lib/cart.rune';

const props = defineProps<{ product: Product; locale: Locale }>();
const t = $derived(messages[props.locale]);
const variants = $derived(props.product.variants ?? []);

// starts on the first size that can be bought
let variant = $state(props.product.variants?.find((v) => v.stock !== 0)?.name ?? '');
let quantity = $state(1);
let added = $state(false);

const left = $derived(stockOf(props.product, variant || undefined));
const unavailable = $derived(soldOut(props.product) || left === 0);
const unit = $derived(variants.find((v) => v.name === variant)?.price ?? props.product.price);

function add(event: Event) {
	event.preventDefault();
	cart.add(
		{
			product: props.product.id,
			...(variant ? { variant } : {}),
			title: props.product.title,
			slug: props.product.slug,
			unit,
			image: mediaUrl(usePublicCms(), props.product.image),
		},
		quantity,
	);
	added = true;
}
</script>

<template lang="braceml">
	form onsubmit={add} {
		if variants.length {
			.field {
				label for=variant '{t.shop.option}'
				select#variant name=variant bind:value={variant} onchange={() => (added = false)} {
					each variants as v (v.name) {
						option value={v.name} disabled={v.stock === 0} '{v.name}{v.stock === 0 ? " – " + t.shop.soldOut : ""}'
					}
				}
			}
		}
		.row {
			.field {
				label for=quantity '{t.shop.quantity}'
				input#quantity type=number min=1 max={left ?? 99} v-model.number="quantity"
			}
			button.btn type=submit disabled={unavailable} '{unavailable ? t.shop.soldOut : t.shop.add}'
		}
		if left !== null && left > 0 && left <= 5 {
			p.card__meta '{fill(t.shop.lowStock, { n: left })}'
		}
		p.notice.notice--ok role=status hidden={!added} '{added ? t.shop.added : ""}'
	}
</template>
