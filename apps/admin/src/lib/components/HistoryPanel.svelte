<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { query } from 'getby.js/svelte';
	import { useClient } from 'getby.js/sveltekit';
	import { fieldLabel, type Collection } from '@brace-cms/schema';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '#lib/components/ui/sheet/index.js';
	import { whose } from '#lib/client.js';
	import { diffEntry } from '#lib/diff.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	type VersionInfo = { id: number; kind: 'save' | 'publish' | 'restore' | 'autosave'; author: string | null; createdAt: string };
	type Version = VersionInfo & { data: Record<string, unknown> };

	/** An entry's versions, with what restoring one would change, and a button to do it unless `canRestore` is false. */
	let {
		open = $bindable(false),
		collection,
		current,
		canRestore = true,
		etag = '',
		settled,
		onrestore,
	}: {
		open?: boolean;
		collection: Collection;
		current: Record<string, unknown>;
		canRestore?: boolean;
		/** The version of the entry the page started from: restoring is refused when the entry has changed since. */
		etag?: string;
		/** Resolves once the saves the page has on its way are done, so `etag` is the version they made. */
		settled?: () => Promise<unknown>;
		/** Called once a version is restored, before the page loads it. */
		onrestore?: () => void;
	} = $props();

	const endpoint = () => `${page.url.pathname.replace(/\/$/, '')}/versions`;
	// a restore on its way: the button waits, so one click is one restore
	let restoring = $state(false);
	const api = useClient();
	const list = query<VersionInfo[]>(api, () => (open ? { url: endpoint(), cache: whose() } : null));
	let versions = $derived(list.current);
	let selectedId = $state<number | null>(null);
	// not kept: an autosave is written over under the same number, and Restore must restore what the diff shows
	const selected = query<Version>(api, () =>
		open && selectedId !== null ? { url: endpoint(), query: { v: selectedId }, cache: false } : null,
	);
	let chosen = $derived(selected.current);

	const kindLabel = (kind: VersionInfo['kind']) =>
		({ save: m.version_save(), publish: m.version_publish(), restore: m.version_restore(), autosave: m.version_autosave() })[kind];
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));
</script>

<template lang="braceml">
	Sheet bind:open onOpenChange={(isOpen) => { if (!isOpen) selectedId = null; }} {
		SheetContent class="overflow-y-auto data-[side=end]:w-full data-[side=end]:sm:max-w-2xl" {
			SheetHeader {
				SheetTitle '{m.history()}'
				SheetDescription '{m.history_intro()}'
			}
			div class="grid gap-6 px-4 pb-6 md:grid-cols-[14rem_1fr]" {
				if open {
					if versions {
						if versions.length {
							ol class="grid content-start gap-1" {
								each versions as v (v.id) {
									li > button(
										type=button
										onclick={() => (selectedId = v.id)}
										aria-pressed={selectedId === v.id}
										class="grid w-full gap-0.5 rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted aria-pressed:bg-muted"
									) {
										span class="font-medium" '{kindLabel(v.kind)}'
										span class="text-xs text-muted-foreground" '{dateFormat.format(new Date(v.createdAt))}'
										if v.author {
											span class="truncate text-xs text-muted-foreground" '{v.author}'
										}
									}
								}
							}
						} else {
							p class="text-sm text-muted-foreground" '{m.no_versions()}'
						}
					} else if !list.error {
						p class="text-sm text-muted-foreground" '{m.loading()}'
					}
					if list.error {
						p class="text-sm text-destructive" '{m.load_failed()}'
					}
				}

				div class="grid content-start gap-4" {
					if selectedId !== null {
						if selected.error {
							p class="text-sm text-destructive" '{m.load_failed()}'
						} else if chosen {
							@const changes = diffEntry(collection.fields, current, chosen.data)
							h3 class="text-sm font-medium" '{m.restore_changes()}'
							if changes.length {
								each changes as change (change.field.name) {
									div class="grid gap-1" {
										span class="text-xs font-medium text-muted-foreground" '{fieldLabel(change.field)}'
										p class="whitespace-pre-wrap rounded-md border p-2 text-sm" dir=auto {
											each change.parts as part, i (i) {
												if part.change === 'removed' {
													del class="bg-destructive/15 text-destructive" '{part.text}'
												} else if part.change === 'added' {
													ins class="bg-emerald-500/15 text-emerald-800 no-underline dark:text-emerald-300" '{part.text}'
												} else {
													'{part.text}'
												}
											}
										}
									}
								}
							} else {
								p class="text-sm text-muted-foreground" '{m.no_changes()}'
							}
							if canRestore {
								form(
									method=POST
									action="?/restore"
									onsubmit={() => (restoring = true)}
									use:enhance={async ({ formData }) => {
										await settled?.();
										formData.set('_version', etag);
										return async ({ result, update }) => {
											restoring = false;
											if (result.type === 'error') {
												toast.error(m.request_failed());
												return;
											}
											if (result.type === 'success') {
												toast.success(m.restored());
												onrestore?.();
												open = false;
												void list.refetch();
											} else if (result.type === 'failure') {
												const fields = Object.keys((result.data?.restoreIssues as object) ?? {}).join(', ');
												toast.error(String(result.data?.message ?? m.version_invalid({ fields })));
											}
											await update({ reset: false });
										};
									}}
								) {
									input type=hidden name=version value={chosen.id}
									input type=hidden name=_version value={etag}
									Button type=submit variant=outline disabled={!changes.length || restoring} '{m.restore_version()}'
								}
							}
						} else {
							p class="text-sm text-muted-foreground" '{m.loading()}'
						}
					} else {
						p class="text-sm text-muted-foreground" '{m.pick_version()}'
					}
				}
			}
		}
	}
</template>
