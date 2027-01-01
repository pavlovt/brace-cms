<script lang="ts">
	import { resolve } from '$app/paths';
	import { query } from 'getby.js/svelte';
	import { useClient } from 'getby.js/sveltekit';
	import CheckIcon from '@lucide/svelte/icons/check';
	import FileIcon from '@lucide/svelte/icons/file';
	import LockIcon from '@lucide/svelte/icons/lock';
	import UploadDrop from '#lib/components/UploadDrop.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter } from '#lib/components/ui/sheet/index.js';
	import { isImage, variantUrl, type MediaItem, type MediaList } from '#lib/media.js';
	import { m } from '#lib/paraglide/messages.js';

	/** A side panel to pick files from the media library, or upload new ones. */
	let {
		open = $bindable(false),
		mimeTypes,
		many = false,
		selected,
		onpick,
		privacy,
		needAlt = true,
	}: {
		open?: boolean;
		/** Like `['image/*']`; files of other types aren't offered. */
		mimeTypes?: string[];
		many?: boolean;
		selected: string[];
		/** Called for each file clicked; for a single file the panel then closes. */
		onpick: (item: MediaItem) => void;
		/** Only public files, or only private ones, are offered, and new files are made so. Without it, all are. */
		privacy?: 'public' | 'private';
		/** Whether an image without alt text can't be picked. False where the alt text is asked for on picking. */
		needAlt?: boolean;
	} = $props();

	let q = $state('');

	const allowed = (item: MediaItem) =>
		!mimeTypes ||
		mimeTypes.some((p) => (p.endsWith('/*') ? item.mimeType.startsWith(p.slice(0, -1)) : item.mimeType === p));

	// one pattern can be filtered by the API; several are filtered here
	// not kept: a file may be gone since, and the signed link of a private one stops working after an hour or two
	const found = query<MediaList>(useClient(), () => {
		if (!open) return null;
		const params: Record<string, string> = { limit: '60' };
		if (q) params.q = q;
		if (mimeTypes?.length === 1) params.type = mimeTypes[0];
		if (privacy) params.private = privacy === 'private' ? '1' : '0';
		return { url: resolve('/media/items'), query: params, cache: false };
	});
	let items = $derived(found.current?.docs.filter(allowed));

	function pick(item: MediaItem) {
		onpick(item);
		if (!many) open = false;
	}
</script>

<template lang="braceml">
	Sheet bind:open {
		SheetContent class="overflow-y-auto data-[side=end]:w-full data-[side=end]:sm:max-w-2xl" {
			SheetHeader > SheetTitle '{many ? m.choose_files_title() : m.choose_file()}'
			div class="grid gap-4 px-4" {
				UploadDrop(
					accept={mimeTypes?.join(',')}
					private={privacy && privacy === 'private'}
					onuploaded={(item) => {
						void found.refetch();
						if (allowed(item) && !(needAlt && isImage(item) && !item.alt)) pick(item);
					}}
				)
				Input type=search bind:value={q} placeholder={m.search_files()} aria-label={m.search()}
				if open {
					if found.error {
						p class="text-sm text-destructive" '{m.load_failed()}'
					} else if items {
						if items.length {
							ul class="grid grid-cols-3 gap-3 sm:grid-cols-4" {
								each items as item (item.id) {
									@const chosen = selected.includes(item.id)
									@const needsAlt = needAlt && isImage(item) && !item.alt
									li {
										button(
											type=button
											disabled={needsAlt}
											onclick={() => pick(item)}
											aria-pressed={chosen}
											title={needsAlt ? m.missing_alt_pick() : item.filename}
											class="group relative grid w-full gap-1 rounded-md text-start focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50"
										) {
											div class="flex aspect-square items-center justify-center overflow-hidden rounded-md border bg-muted group-aria-pressed:ring-2 group-aria-pressed:ring-primary" {
												if isImage(item) {
													img src={variantUrl(item.url, 'w=400')} alt={item.alt ?? ''} loading=lazy class="size-full object-cover"
												} else {
													FileIcon class="size-8 text-muted-foreground"
												}
											}
											if chosen {
												span class="absolute end-1 top-1 rounded-full bg-primary p-0.5 text-primary-foreground" > CheckIcon class="size-3"
											}
											span class="truncate text-xs" dir=ltr '{item.filename}'
											if item.private {
												span class="flex items-center gap-1 text-xs text-muted-foreground" {
													LockIcon class="size-3"
													'{m.media_private()}'
												}
											}
										}
									}
								}
							}
						} else {
							p class="text-sm text-muted-foreground" '{m.no_media()}'
						}
					} else {
						p class="text-sm text-muted-foreground" '{m.loading()}'
					}
				}
				if needAlt {
					p class="text-xs text-muted-foreground" '{m.missing_alt_pick()}'
				}
			}
			if many {
				SheetFooter > Button onclick={() => (open = false)} '{m.done()}'
			}
		}
	}
</template>
