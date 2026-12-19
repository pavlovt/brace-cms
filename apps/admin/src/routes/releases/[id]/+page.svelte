<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import { collectionLabel } from '@brace-cms/schema';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { collectionPath } from '#lib/fields.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let release = $derived(data.release);
	let isOpen = $derived(release.status === 'open');
	let confirmPublish = $state(false);
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));
	let scheduleIssues = $derived<Record<string, string[]>>((form && 'issues' in form ? form.issues : null) ?? {});

	const collectionName = (slug: string) => {
		const collection = data.collections.find((c) => c.slug === slug);
		return collection ? collectionLabel(collection, false) : slug;
	};
	const entryHref = (slug: string, id: string) => {
		const collection = data.collections.find((c) => c.slug === slug);
		return localizeHref(collection?.single ? collectionPath(collection) : `/${slug}/${id}`);
	};

	const toastOn = (message: string) => () => async ({ result, update }: { result: { type: string; data?: Record<string, unknown> }; update: () => Promise<void> }) => {
		if (result.type === 'success') toast.success(message);
		else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
		await update();
	};
</script>

<template lang="braceml">
	svelte:head > title '{release.name} · {m.app_name()}'

	a href={localizeHref('/releases')} class="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" {
		ArrowLeftIcon class="size-4 rtl:rotate-180"
		'{m.nav_releases()}'
	}
	h1 class="text-2xl font-semibold tracking-tight" '{release.name}'
	p class="mt-1 text-sm text-muted-foreground" {
		if !isOpen && release.publishedAt {
			'{m.release_published_at({ time: dateFormat.format(new Date(release.publishedAt)) })}'
		} else if release.scheduledAt {
			'{m.release_scheduled_at({ time: dateFormat.format(new Date(release.scheduledAt)) })}'
		} else {
			'{m.release_not_scheduled()}'
		}
		if release.createdBy {
			' · {release.createdBy}'
		}
	}

	if release.items.length {
		ul class="mt-6 grid max-w-3xl gap-2" {
			each release.items as item (item.collection + item.entryId) {
				li class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-3" {
					span class="rounded bg-muted px-1.5 text-xs font-medium" '{item.action === "publish" ? m.publish() : m.unpublish()}'
					if item.skipped {
						span class="text-sm text-amber-700 dark:text-amber-400" '{m.release_skipped()}'
					}
					if item.entry {
						a href={entryHref(item.collection, item.entryId)} class="font-medium hover:underline" '{item.entry.title}'
						span class="text-sm text-muted-foreground" '{collectionName(item.collection)}'
						if item.entry.status !== null {
							StatusBadge status={item.entry.status}
						}
						if item.action === 'publish' && isOpen && !item.entry.ready {
							span class="text-sm text-amber-700 dark:text-amber-400" '{m.release_not_ready()}'
						}
					} else {
						span class="text-muted-foreground" '{m.release_entry_gone()}'
					}
					if isOpen {
						form method=POST action="?/remove" class="ms-auto" use:enhance={toastOn(m.removed())} {
							input type=hidden name=collection value={item.collection}
							input type=hidden name=entry value={item.entryId}
							Button type=submit variant=ghost size=sm '{m.remove()}'
						}
					}
				}
			}
		}
	} else {
		p class="mt-6 text-muted-foreground" '{m.release_empty()}'
	}

	if isOpen {
		div class="mt-8 grid max-w-3xl gap-6" {
			div class="flex flex-wrap items-center gap-2" {
				if confirmPublish {
					span class="text-sm" '{m.release_confirm()}'
					form method=POST action="?/publish" use:enhance={toastOn(m.release_done())} {
						Button type=submit '{m.publish()}'
					}
					Button variant=ghost onclick={() => (confirmPublish = false)} '{m.cancel()}'
				} else {
					Button onclick={() => (confirmPublish = true)} disabled={!release.items.length} '{m.release_publish_now()}'
				}
			}

			form(
				method=POST
				action="?/schedule"
				class="flex flex-wrap items-end gap-2"
				use:enhance={({ formData }) => {
					const local = String(formData.get('local') ?? '');
					formData.set('at', local ? new Date(local).toISOString() : '');
					return toastOn(m.scheduled())();
				}}
			) {
				div class="grid gap-1" {
					Label for="release-at" class="text-xs" '{m.schedule_when()}'
					Input id="release-at" name=local type=datetime-local required class="w-auto" aria-invalid={scheduleIssues.at ? true : undefined}
				}
				Button type=submit variant=outline '{release.scheduledAt ? m.release_reschedule() : m.schedule_submit()}'
				if release.scheduledAt {
					Button type=submit variant=ghost formaction="?/unschedule" formnovalidate '{m.release_unschedule()}'
				}
				if scheduleIssues.at {
					p class="basis-full text-sm text-destructive" '{scheduleIssues.at.join(" ")}'
				}
			}

			form method=POST action="?/delete" use:enhance {
				Button type=submit variant=ghost class="text-destructive" '{m.release_delete()}'
			}
		}
	}
</template>
