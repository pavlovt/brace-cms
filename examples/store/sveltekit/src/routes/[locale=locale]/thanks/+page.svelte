<script lang="ts">
	import { onMount } from 'svelte';
	import { href, messages } from '@store/shared';
	import Seo from '#lib/components/Seo.svelte';
	import { cart } from '#lib/cart.svelte.js';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);

	// the payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose
	onMount(() => cart.clear());
</script>

<template lang="braceml">
  Seo title={t.thanks.title} siteName={data.settings.siteName} locale={locale}
  div class="page container narrow" {
    h1 '{t.thanks.title}'
    p class="lead" '{t.thanks.text}'
    p {
      a class="btn" href={href(locale, 'shop')} '{t.thanks.back}'
    }
  }
</template>
