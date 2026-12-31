<script lang="ts">
	import { resolve } from '$app/paths';
	import Docs from '#lib/components/Docs.svelte';
	import { markdownUrl, site } from '#lib/llms.js';
	import { baseLocale, getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import { m } from '#lib/paraglide/messages.js';
	import { repo } from '#lib/repo.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const guideHref = (slug: string) => localizeHref(resolve('/docs/[[slug]]', { slug }));
</script>

<template lang="braceml">
	svelte:head {
		title '{data.guide ? data.guide.title : m.nav_docs()} · brace-cms'
		link rel=alternate type="text/markdown" href={markdownUrl({ slug: data.guide?.slug ?? '' })}
		link rel=describedby type="text/plain" href="{site}/llms.txt" title="llms.txt"
	}

	Docs guides={data.guides} {
		if getLocale() !== baseLocale {
			p class="muted small" '{m.docs_english_only()}'
		}
		if data.guide {
			h1 lang=en '{data.guide.title}'
			div lang=en {
				@html data.guide.html
			}
			p class=small {
				a href="{repo}/edit/main/docs/guide/{data.guide.slug}.md" '{m.edit_on_github()}'
			}
		} else {
			h1 '{m.nav_docs()}'
			p '{m.docs_intro()}'
			ul lang=en {
				each data.guides as item (item.slug) {
					li > a href={guideHref(item.slug)} '{item.title}'
				}
			}
		}
	}
</template>
