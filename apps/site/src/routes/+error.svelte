<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
</script>

<template lang="braceml">
	div class="mx-auto max-w-xl px-4 py-24 text-center" {
		p class="text-4xl font-semibold" '{page.status}'
		p class="mt-2 text-muted-foreground" '{page.status === 404 ? m.not_found() : page.error?.message}'
		a href={localizeHref(resolve('/'))} class="mt-6 inline-block underline underline-offset-4" '{m.back_home()}'
	}
</template>
