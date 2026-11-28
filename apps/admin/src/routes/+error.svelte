<script lang="ts">
	import { page } from '$app/state';
</script>

<template lang="braceml">
	div class="mx-auto max-w-xl py-16 text-center" {
		p class="text-4xl font-semibold" '{page.status}'
		p class="mt-2 text-muted-foreground" '{page.error?.message}'
	}
</template>
