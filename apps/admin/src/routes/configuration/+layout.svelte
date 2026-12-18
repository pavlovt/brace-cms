<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { tabsFor } from '#lib/configuration.js';
	import { m } from '#lib/paraglide/messages.js';
	import { deLocalizeHref, localizeHref } from '#lib/paraglide/runtime.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	let tabs = $derived(tabsFor(data.permissions, data.ai));
	let path = $derived(deLocalizeHref(page.url.pathname));
	// a tab is a link to its page, as a list of links with the current one marked, which the keyboard reaches with Tab
	const href = (slug: string) => localizeHref(`${resolve('/configuration')}/${slug}`);
	const isCurrent = (slug: string) => path === `/configuration/${slug}` || path.startsWith(`/configuration/${slug}/`);
</script>

<template lang="braceml">
	svelte:head > title '{m.configuration_title()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.configuration_title()}'

	nav aria-label={m.configuration_title()} class="mt-4 border-b" {
		ul class="-mb-px flex flex-wrap gap-1 text-sm" {
			each tabs as tab (tab.slug) {
				li {
					a(
						href={href(tab.slug)}
						class="block border-b-2 border-transparent px-3 py-2 text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground"
						aria-current={isCurrent(tab.slug) ? 'page' : undefined}
					) '{tab.label()}'
				}
			}
		}
	}

	div class="mt-6" {
		@render children()
	}
</template>
