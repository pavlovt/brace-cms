<script lang="ts">
	import { resolve } from '$app/paths';
	import { collectionLabel } from '@brace-cms/schema';
	import { collectionPath, stageText } from '#lib/fields.js';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Card, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// the collections brace-cms keeps for itself, such as the flags, have their own pages
	let content = $derived(data.collections.filter((collection) => !collection.system));
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));
	const collectionOf = (slug: string) => data.collections.find((c) => c.slug === slug);
	/** The page of an entry; a single entry's page isn't named by its id. */
	const entryHref = (collection: string, id: string) =>
		localizeHref(resolve('/[collection]/[id]', { collection, id: collectionOf(collection)?.single ? 'edit' : id }));
	let lists = $derived([
		{ title: m.dashboard_review(), entries: data.dashboard.review },
		{ title: m.dashboard_recent(), entries: data.dashboard.recent },
	].filter((list) => list.entries.length));
</script>

<template lang="braceml">
	svelte:head > title '{m.dashboard_title()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.dashboard_title()}'
	p class="mt-1 text-muted-foreground" '{m.dashboard_intro()}'

	div class="mt-6 grid max-w-6xl gap-4 empty:hidden lg:grid-cols-2" {
		each lists as list (list.title) {
			section class="rounded-xl border p-4" aria-label={list.title} {
				h2 class="text-sm font-medium" '{list.title}'
				ul class="mt-2 grid gap-2 text-sm" {
					each list.entries as item (`${item.collection}/${item.id}`) {
						@const source = collectionOf(item.collection)
						li {
							div class="flex flex-wrap items-center gap-2" {
								a href={entryHref(item.collection, item.id)} class="font-medium hover:underline" '{item.title === item.id ? m.untitled() : item.title}'
								StatusBadge status={item.status}
								if source && item.stage && item.status !== 'published' {
									span class="text-xs text-muted-foreground" '{stageText(source, item.stage)}'
								}
							}
							p class="text-xs text-muted-foreground" '{[source ? collectionLabel(source, false) : item.collection, dateFormat.format(new Date(item.updatedAt)), item.author].filter(Boolean).join(" · ")}'
						}
					}
				}
			}
		}
		if data.dashboard.tasks.length {
			section class="rounded-xl border p-4" aria-labelledby="tasks-heading" {
				h2 id="tasks-heading" class="text-sm font-medium" '{m.dashboard_tasks()}'
				ul class="mt-2 grid gap-2 text-sm" {
					each data.dashboard.tasks as item, n (n) {
						li {
							a href={entryHref(item.collection, item.id)} class="font-medium hover:underline" '{item.task}'
							p class="text-xs text-muted-foreground" '{[item.title === item.id ? m.untitled() : item.title, item.from, dateFormat.format(new Date(item.at))].join(" · ")}'
						}
					}
				}
			}
		}
		if data.dashboard.scheduled.length {
			section class="rounded-xl border p-4" aria-labelledby="scheduled-heading" {
				h2 id="scheduled-heading" class="text-sm font-medium" '{m.dashboard_scheduled()}'
				ul class="mt-2 grid gap-2 text-sm" {
					each data.dashboard.scheduled as item, n (n) {
						li class="flex flex-wrap items-center gap-2" {
							a href={item.release ? localizeHref(resolve('/releases/[id]', { id: item.release })) : entryHref(item.collection ?? '', item.id ?? '')} class="font-medium hover:underline" '{item.title === item.id ? m.untitled() : item.title}'
							span class="text-xs text-muted-foreground" '{item.action === "publish" ? m.schedule_publish_at({ time: dateFormat.format(new Date(item.at)) }) : m.schedule_unpublish_at({ time: dateFormat.format(new Date(item.at)) })}'
						}
					}
				}
			}
		}
	}

	div class="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" {
		each content as collection (collection.slug) {
			a href={localizeHref(collectionPath(collection))} class="group rounded-xl focus-visible:outline-2" {
				Card class="transition-colors group-hover:bg-muted/50" > CardHeader {
					CardTitle '{collectionLabel(collection)}'
					CardDescription {
						@const total = data.totals[collection.slug]
						'{total === null ? m.single_entry() : m.entries_count({ count: total })}'
					}
				}
			}
		}
	}
</template>
