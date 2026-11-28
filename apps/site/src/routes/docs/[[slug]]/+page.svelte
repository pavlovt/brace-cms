<script lang="ts">
	import { resolve } from '$app/paths';
	import { baseLocale, getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import { m } from '#lib/paraglide/messages.js';
	import { repo } from '#lib/guides.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const guideHref = (slug: string) => localizeHref(resolve('/docs/[[slug]]', { slug }));
</script>

<template lang="braceml">
	svelte:head > title '{data.guide ? data.guide.title : m.nav_docs()} · brace-cms'

	div class="mx-auto flex w-full max-w-7xl gap-10 px-4 py-8" {
		nav class="sticky top-4 hidden h-fit w-52 shrink-0 lg:block" aria-label={m.guides()} {
			p class="mb-2 text-sm font-semibold" '{m.guides()}'
			ul class="space-y-1 text-sm" {
				each data.guides as item (item.slug) {
					li > a(
						href={guideHref(item.slug)}
						class="text-muted-foreground hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
						aria-current={data.guide?.slug === item.slug ? 'page' : undefined}
					) '{item.title}'
				}
			}
		}

		article class="min-w-0 max-w-3xl flex-1" {
			if getLocale() !== baseLocale {
				p class="mb-6 rounded-md border bg-muted/50 px-4 py-2 text-sm" '{m.docs_english_only()}'
			}
			if data.guide {
				h1 class="text-3xl font-semibold tracking-tight" lang=en '{data.guide.title}'
				div class="prose mt-6 max-w-none dark:prose-invert prose-pre:bg-muted prose-pre:text-foreground prose-code:before:content-none prose-code:after:content-none" lang=en {
					@html data.guide.html
				}
				p class="mt-10 text-sm" {
					a href="{repo}/edit/main/docs/guide/{data.guide.slug}.md" class="text-muted-foreground underline hover:text-foreground" '{m.edit_on_github()}'
				}
			} else {
				h1 class="text-3xl font-semibold tracking-tight" '{m.nav_docs()}'
				p class="mt-2 text-muted-foreground" '{m.docs_intro()}'
				ol class="mt-8 grid gap-4" lang=en {
					each data.guides as item (item.slug) {
						li > a href={guideHref(item.slug)} class="block rounded-lg border p-4 hover:bg-muted/50" {
							span class="font-medium" '{item.title}'
							span class="mt-1 block text-sm text-muted-foreground" '{item.intro}'
						}
					}
				}
			}
		}

		if data.guide && data.guide.toc.length {
			aside class="sticky top-4 hidden h-fit max-h-[calc(100dvh-2rem)] w-52 shrink-0 overflow-y-auto xl:block" aria-label={m.contents()} {
				p class="mb-2 text-sm font-semibold" '{m.contents()}'
				ul class="space-y-1 text-sm" lang=en {
					each data.guide.toc as entry (entry.id) {
						li class:ps-3={entry.depth === 3} {
							a href="#{entry.id}" class="text-muted-foreground hover:text-foreground" '{entry.text}'
						}
					}
				}
			}
		}
	}
</template>
