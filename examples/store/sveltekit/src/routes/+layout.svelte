<script lang="ts">
	import '@store/shared/styles.css';
	import { onMount } from 'svelte';
	import { cartKey } from '@store/shared';
	import { cart } from '#lib/cart.svelte.js';

	let { children } = $props();

	onMount(() => {
		cart.load();
		const onStorage = (e: StorageEvent) => e.key === cartKey && cart.load();
		addEventListener('storage', onStorage);
		// the page can be used: the tests wait for this before they click
		document.documentElement.dataset.ready = 'true';
		return () => removeEventListener('storage', onStorage);
	});
</script>

<template lang="braceml">
  @render children()
</template>
