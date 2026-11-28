<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { m } from '#lib/paraglide/messages.js';

	/** An entry's publishing status, as the API reports it with `draft=1`. */
	let { status }: { status: unknown } = $props();

	let label = $derived(
		status === 'published' ? m.status_published() : status === 'changed' ? m.status_changed() : m.status_draft(),
	);
</script>

<template lang="braceml">
	Badge variant={status === 'published' ? 'secondary' : 'outline'} class={status === 'changed' ? 'border-amber-500/50 text-amber-700 dark:text-amber-400' : ''} '{label}'
</template>
