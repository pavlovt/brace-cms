<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));
	let open = $derived(data.releases.filter((r) => r.status === 'open'));
	let done = $derived(data.releases.filter((r) => r.status === 'published'));
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_releases()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_releases()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.releases_intro()}'

	form method=POST action="?/create" class="mt-6 flex max-w-md gap-2" use:enhance {
		Input name=name required placeholder={m.release_name()} aria-label={m.release_name()} value={form?.name ?? ''} aria-invalid={form?.issues?.name ? true : undefined}
		Button type=submit '{m.new_release()}'
	}
	if form?.issues?.name {
		p class="mt-1 text-sm text-destructive" '{form.issues.name.join(" ")}'
	}

	snippet list(releases: typeof data.releases) {
		ul class="mt-2 grid max-w-3xl gap-2" {
			each releases as release (release.id) {
				li > a href={localizeHref(`/releases/${release.id}`)} class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-3 hover:bg-muted/50" {
					span class="font-medium" '{release.name}'
					span class="text-sm text-muted-foreground" '{m.release_items({ count: release.itemCount })}'
					span class="ms-auto text-sm text-muted-foreground" {
						if release.status === 'published' && release.publishedAt {
							'{m.release_published_at({ time: dateFormat.format(new Date(release.publishedAt)) })}'
						} else if release.scheduledAt {
							'{m.release_scheduled_at({ time: dateFormat.format(new Date(release.scheduledAt)) })}'
						} else {
							'{m.release_not_scheduled()}'
						}
					}
				}
			}
		}
	}

	h2 class="mt-8 text-lg font-semibold" '{m.releases_open()}'
	if open.length {
		@render list(open)
	} else {
		p class="mt-2 text-muted-foreground" '{m.no_releases()}'
	}
	if done.length {
		h2 class="mt-8 text-lg font-semibold" '{m.releases_done()}'
		@render list(done)
	}
</template>
