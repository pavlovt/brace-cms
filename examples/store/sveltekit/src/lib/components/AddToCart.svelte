<script lang="ts">
	import { mediaUrl, messages, soldOut, stockOf, fill, type Locale, type Product } from '@store/shared';
	import { cart } from '#lib/cart.svelte.js';
	import { cmsUrl } from '#lib/cms.js';

	let { product, locale }: { product: Product; locale: Locale } = $props();
	const t = $derived(messages[locale]);
	const variants = $derived(product.variants ?? []);

	// starts on the first size that can be bought
	// svelte-ignore state_referenced_locally
	let variant = $state(variants.find((v) => v.stock !== 0)?.name ?? '');
	let quantity = $state(1);
	let added = $state(false);

	const left = $derived(stockOf(product, variant || undefined));
	const unavailable = $derived(soldOut(product) || left === 0);
	const unit = $derived(variants.find((v) => v.name === variant)?.price ?? product.price);

	function add(event: SubmitEvent) {
		event.preventDefault();
		cart.add({
			product: product.id,
			...(variant ? { variant } : {}),
			title: product.title,
			slug: product.slug,
			unit,
			image: mediaUrl(cmsUrl(), product.image),
		}, quantity);
		added = true;
	}
</script>

<template lang="braceml">
  form onsubmit={add} {
    if variants.length {
      div class="field" {
        label for="variant" '{t.shop.option}'
        select id="variant" name="variant" bind:value={variant} onchange={() => (added = false)} {
          each variants as v (v.name) {
            option(
              value={v.name}
              disabled={v.stock === 0}
            ) "{v.name}{v.stock === 0 ? ` – ${t.shop.soldOut}` : ''}"
          }
        }
      }
    }
    div class="row" {
      div class="field" {
        label for="quantity" '{t.shop.quantity}'
        input id="quantity" type="number" min="1" max={left ?? 99} bind:value={quantity}
      }
      button(
        class="btn"
        type="submit"
        disabled={unavailable}
      ) '{unavailable ? t.shop.soldOut : t.shop.add}'
    }
    if left !== null && left > 0 && left <= 5 {
      p class="card__meta" '{fill(t.shop.lowStock, { n: left })}'
    }
    p class="notice notice--ok" role="status" hidden={!added} "{added ? t.shop.added : ''}"
  }
</template>
