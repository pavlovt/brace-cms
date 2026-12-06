<script lang="ts">
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_forms()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_forms()}'

	ul class="mt-6 divide-y rounded-md border" {
		each data.forms as form (form.slug) {
			li {
				a href={localizeHref(resolve('/forms/[slug]', { slug: form.slug }))} class="flex items-center justify-between gap-3 p-4 hover:bg-muted" {
					span class="font-medium" '{form.label ?? form.slug}'
					span class="text-sm text-muted-foreground" '{form.store ? m.entries_count({ count: form.count }) : m.forms_not_stored()}'
				}
			}
		}
	}
</template>
