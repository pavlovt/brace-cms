<script lang="ts">
	import { resolve } from '$app/paths';
	import { collectionLabel } from '@brace-cms/schema';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let model = $derived(data.model);
	let fromCode = $derived(data.collections.filter((c) => !c.system && !model.collections.some((f) => f.slug === c.slug)));
	let missing = $derived(model.collections.map((c) => c.slug).filter((slug) => !model.imported.includes(slug)));
	let pending = $derived(model.loaded !== model.current);
	const snippetText = `import schema from './cms.schema.json' with { type: 'json' };
export default defineConfig({ collections: [...fromSchema(schema)] });`;
	const editPath = (slug?: string) => localizeHref(resolve('/builder/edit')) + (slug ? `?collection=${encodeURIComponent(slug)}` : '');
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_builder()} · {m.app_name()}'

	div class="flex flex-wrap items-center justify-between gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{m.nav_builder()}'
		Button href={editPath()} {
			PlusIcon class="size-4"
			'{m.builder_new()}'
		}
	}
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.builder_intro({ file: model.file })}'

	if pending {
		p class="mt-4 rounded-md border bg-muted p-4 text-sm" role=status '{m.builder_restarting()}'
	} else if missing.length {
		div class="mt-4 rounded-md border bg-muted p-4 text-sm" {
			p '{m.builder_not_imported({ names: missing.join(", ") })}'
			pre dir=ltr class="mt-2 overflow-x-auto text-xs" '{snippetText}'
		}
	}

	ul class="mt-6 divide-y rounded-md border" {
		each model.collections as collection (collection.slug) {
			li {
				a href={editPath(collection.slug)} class="flex items-center justify-between gap-3 p-4 hover:bg-muted" {
					span class="font-medium" '{collectionLabel(collection)}'
					span class="font-mono text-xs text-muted-foreground" dir=ltr '{collection.slug}'
				}
			}
		}
		each fromCode as collection (collection.slug) {
			li class="flex items-center justify-between gap-3 p-4 text-muted-foreground" {
				span '{collectionLabel(collection)}'
				span class="rounded bg-muted px-2 py-0.5 text-xs" '{m.builder_in_code()}'
			}
		}
	}
</template>
