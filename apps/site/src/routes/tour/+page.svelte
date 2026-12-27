<script lang="ts">
	import { asset, resolve } from '$app/paths';
	import Docs from '#lib/components/Docs.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// made by scripts/screenshots.mjs, in light and dark
	const screens = [
		{ name: 'dashboard', title: m.tour_dashboard_title, text: m.tour_dashboard_text },
		{ name: 'posts', title: m.tour_posts_title, text: m.tour_posts_text },
		{ name: 'editor', title: m.tour_editor_title, text: m.tour_editor_text },
		{ name: 'blocks', title: m.tour_blocks_title, text: m.tour_blocks_text },
		{ name: 'history', title: m.tour_history_title, text: m.tour_history_text },
		{ name: 'media', title: m.tour_media_title, text: m.tour_media_text },
		{ name: 'image', title: m.tour_image_title, text: m.tour_image_text },
		{ name: 'releases', title: m.tour_releases_title, text: m.tour_releases_text },
	] as const;

	const image = (file: string) => asset(`/tour/${file}.webp` as '/tour/dashboard-light.webp');
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_tour()} · brace-cms'

	Docs guides={data.guides} {
		h1 '{m.tour_title()}'
		p class="mt-2 max-w-2xl text-muted-foreground" '{m.tour_intro()}'

		ol class="mt-10 grid gap-16" {
			each screens as screen, i (screen.name) {
				li class="grid gap-4" {
					div {
						h2 class="text-xl font-semibold tracking-tight" '{screen.title()}'
						p class="mt-1 max-w-3xl text-muted-foreground" '{screen.text()}'
					}
					// the screenshot in the site's own theme
					img(
						src={image(`${screen.name}-light`)}
						alt=""
						width=1440
						height=900
						loading={i === 0 ? 'eager' : 'lazy'}
						class="w-full rounded-lg border shadow-sm dark:hidden"
					)
					img(
						src={image(`${screen.name}-dark`)}
						alt=""
						width=1440
						height=900
						loading=lazy
						class="hidden w-full rounded-lg border shadow-sm dark:block"
					)
				}
			}
			li class="grid gap-4" {
				div {
					h2 class="text-xl font-semibold tracking-tight" '{m.tour_rtl_title()}'
					p class="mt-1 max-w-3xl text-muted-foreground" '{m.tour_rtl_text()}'
				}
				img src={image('editor-arabic-light')} alt="" width=1440 height=900 loading=lazy class="w-full rounded-lg border shadow-sm"
			}
		}

		p class="mt-16" {
			a href={localizeHref(resolve('/docs/[[slug]]', { slug: 'getting-started' }))} class="underline underline-offset-4" '{m.tour_try()}'
		}
	}
</template>
