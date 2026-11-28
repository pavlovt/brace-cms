<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_tour()} · brace-cms'

	div class="mx-auto w-full max-w-7xl px-4 py-8" {
		h1 class="text-3xl font-semibold tracking-tight" '{m.tour_title()}'
		p class="mt-2 max-w-2xl text-muted-foreground" '{m.tour_intro()}'
	}
</template>
