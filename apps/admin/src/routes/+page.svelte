<script lang="ts">
	import { resolve } from '$app/paths';
	import { collectionLabel } from '@brace-cms/schema';
	import { Card, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<template lang="braceml">
	svelte:head > title '{m.dashboard_title()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.dashboard_title()}'
	p class="mt-1 text-muted-foreground" '{m.dashboard_intro()}'

	div class="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" {
		each data.collections as collection (collection.slug) {
			a href={localizeHref(resolve('/[collection]', { collection: collection.slug }))} class="group rounded-xl focus-visible:outline-2" {
				Card class="transition-colors group-hover:bg-muted/50" > CardHeader {
					CardTitle '{collectionLabel(collection)}'
					CardDescription '{m.entries_count({ count: data.totals[collection.slug] })}'
				}
			}
		}
	}
</template>
