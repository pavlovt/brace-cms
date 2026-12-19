<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { collectionLabel } from '@brace-cms/schema';
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import FileIcon from '@lucide/svelte/icons/file';
	import LockIcon from '@lucide/svelte/icons/lock';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import { askAi } from '#lib/ai.js';
	import UploadDrop from '#lib/components/UploadDrop.svelte';
	import { Button, buttonVariants } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '#lib/components/ui/sheet/index.js';
	import { formatSize, isImage, variantUrl, type MediaItem } from '#lib/media.js';
	import { m } from '#lib/paraglide/messages.js';
	import UnsavedGuard from '#lib/components/UnsavedGuard.svelte';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let selectedId = $state<string | null>(null);
	let selected = $derived(data.list.docs.find((item) => item.id === selectedId) ?? null);
	const details = (item: MediaItem) =>
		[item.mimeType, formatSize(item.size, getLocale()), item.width && item.height ? `${item.width} × ${item.height}` : ''].filter(Boolean).join(' · ');
	let confirmDelete = $state(false);

	// the alt text being written, which the AI help may fill; saving it is the form's, as for typed text
	let altText = $state('');
	let describing = $state(false);
	// the language of the suggestion, for a site with several; the default one to start with
	let altLocale = $derived(data.contentLocales.defaultLocale ?? '');
	// the help takes pictures, not SVG, which is a document
	// nor a private file, which stays on the server
	const describable = (item: MediaItem) => isImage(item) && !item.mimeType.startsWith('image/svg') && !item.private;
	let altLocales = $derived(data.contentLocales.locales);
	async function suggestAlt(item: MediaItem) {
		if (describing) return;
		describing = true;
		const locale = altLocales.length ? altLocale || altLocales[0].code : undefined;
		const answer = await askAi<{ alt: string }>(
			resolve('/media/[id]/ai/alt', { id: item.id }),
			locale ? { locale } : {},
			'alt',
		);
		describing = false;
		// another file may be open by now
		if (selectedId !== item.id) return;
		if (answer.ok) {
			altText = answer.data.alt;
			toast.success(m.ai_alt_done());
		} else if (answer.message) toast.error(answer.message);
	}

	// the focal point being picked, from 0 to 1; reset when another file is opened
	let focal = $state<{ x: number; y: number } | null>(null);
	function open(item: MediaItem) {
		selectedId = item.id;
		altText = item.alt ?? '';
		confirmDelete = false;
		focal = item.focalX === null || item.focalY === null ? null : { x: item.focalX, y: item.focalY };
	}
	const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
	function pickFocal(e: MouseEvent & { currentTarget: HTMLElement }) {
		// Enter and Space click the button with no pointer (and no position): they take the middle, the arrows move from there
		if (e.detail === 0) {
			focal ??= { x: 0.5, y: 0.5 };
			return;
		}
		const box = e.currentTarget.getBoundingClientRect();
		focal = { x: round((e.clientX - box.left) / box.width), y: round((e.clientY - box.top) / box.height) };
	}
	// the arrow keys move the point in the picture, which is not mirrored in right-to-left languages; Shift moves it further
	function moveFocal(e: KeyboardEvent) {
		const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
		const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
		if (!dx && !dy) return;
		e.preventDefault();
		const step = e.shiftKey ? 0.1 : 0.02;
		const from = focal ?? { x: 0.5, y: 0.5 };
		focal = { x: round(from.x + dx * step), y: round(from.y + dy * step) };
	}

	let pages = $derived(Math.max(1, Math.ceil(data.list.total / data.list.limit)));
	const pageHref = (n: number) => {
		const params = new URLSearchParams(page.url.searchParams.toString());
		params.set('page', String(n));
		return `?${params}`;
	};

	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		toast.success(m.copied());
	}
	const fullUrl = (item: MediaItem) => new URL(item.url, page.url.href).href;
	let sheetForm = $state<HTMLFormElement | null>(null);
	let guard: ReturnType<typeof UnsavedGuard>;
	// the guard must not read data.permissions itself: a reload would count the changes as saved
	let canEdit = $derived(!!data.permissions?.media);
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_media()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_media()}'

	if data.permissions?.media {
		div class="mt-4 max-w-2xl" {
			UploadDrop folder={data.folder === "*" ? "" : data.folder.replace(/\/$/, "")} onuploaded={() => invalidateAll()}
		}
	}

	form method=GET class="mt-6 flex max-w-2xl flex-wrap gap-2" role=search {
		Input type=search name=q value={data.q} placeholder={m.search_files()} aria-label={m.search()} class="w-auto grow"
		select name=folder aria-label={m.media_folder()} class="h-9 rounded-md border bg-background px-2 text-sm" {
			option value="*" selected={data.folder === "*"} '{m.media_all_folders()}'
			option value="" selected={data.folder === ""} '{m.media_no_folder()}'
			each data.folders as item (item.name) {
				option value="{item.name}/" selected={data.folder === `${item.name}/`} '{item.name} ({item.count})'
			}
		}
		if data.tags.length {
			select name=tag aria-label={m.media_tags()} class="h-9 rounded-md border bg-background px-2 text-sm" {
				option value="" '{m.media_all_tags()}'
				each data.tags as item (item.name) {
					option value={item.name} selected={data.tag === item.name} '{item.name} ({item.count})'
				}
			}
		}
		Button type=submit variant=outline '{m.search()}'
	}

	if data.list.docs.length {
		ul class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6" {
			each data.list.docs as item (item.id) {
				li {
					button type=button onclick={() => open(item)} class="group grid w-full gap-1 rounded-md text-start focus-visible:outline-2" {
						div class="flex aspect-square items-center justify-center overflow-hidden rounded-md border bg-muted" {
							if isImage(item) {
								img src={variantUrl(item.url, 'w=400')} alt={item.alt ?? ''} loading=lazy class="size-full object-cover transition-transform group-hover:scale-105"
							} else {
								FileIcon class="size-8 text-muted-foreground"
							}
						}
						span class="truncate text-sm" dir=ltr '{item.filename}'
						if item.site === null && data.sites.length > 1 {
							span class="w-fit rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground" '{m.shared_badge()}'
						}
						if item.private {
							span class="flex w-fit items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground" {
								LockIcon class="size-3"
								'{m.media_private()}'
							}
						}
						if isImage(item) && !item.alt {
							span class="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400" {
								TriangleAlertIcon class="size-3"
								'{m.missing_alt()}'
							}
						}
					}
				}
			}
		}
	} else {
		p class="mt-6 text-muted-foreground" '{data.q ? m.no_matches({ q: data.q }) : m.no_media()}'
	}

	if pages > 1 {
		nav class="mt-4 flex items-center justify-end gap-2 text-sm" {
			span class="me-2 text-muted-foreground" '{m.page_of({ page: data.list.page, pages })}'
			if data.list.page > 1 {
				a href={pageHref(data.list.page - 1)} class={buttonVariants({ variant: 'outline', size: 'sm' })} '{m.previous()}'
			}
			if data.list.page < pages {
				a href={pageHref(data.list.page + 1)} class={buttonVariants({ variant: 'outline', size: 'sm' })} '{m.next()}'
			}
		}
	}

	Sheet bind:open={() => selected !== null, (isOpen) => { if (!isOpen) guard.ask(() => (selectedId = null)); }} {
		SheetContent class="overflow-y-auto data-[side=end]:w-full data-[side=end]:sm:max-w-md" {
			if selected {
				SheetHeader {
					SheetTitle class="break-all" dir=ltr '{selected.filename}'
					SheetDescription {
						'{details(selected)}'
					}
				}
				div class="grid gap-5 px-4 pb-6" {
					if isImage(selected) {
						div class="grid gap-2" {
							button type=button onclick={pickFocal} onkeydown={moveFocal} aria-label={m.focal_label()} class="relative block cursor-crosshair overflow-hidden rounded-md border" aria-describedby="{id}-focal-hint" {
								img src={selected.url} alt={selected.alt ?? ''} class="block w-full"
								if focal {
									span(
										class="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_2px_rgba(0,0,0,0.5)]"
										style="left: {focal.x * 100}%; top: {focal.y * 100}%"
									)
								}
							}
							p id="{id}-focal-hint" class="text-xs text-muted-foreground" '{m.focal_hint()}'
							p class="sr-only" aria-live=polite {
								if focal {
									'{m.focal_position({ x: Math.round(focal.x * 100), y: Math.round(focal.y * 100) })}'
								}
							}
						}
					}

					form(
						bind:this={sheetForm}
						method=POST
						action="?/update"
						class="grid gap-4"
						use:enhance={() => async ({ result, update }) => {
							if (result.type === 'success') toast.success(m.saved());
							else toast.error(m.fix_errors());
							await guard.done(result, () => update({ reset: false }));
						}}
					) {
						input type=hidden name=id value={selected.id}
						input type=hidden name=focalX value={focal?.x ?? ''}
						input type=hidden name=focalY value={focal?.y ?? ''}
						if isImage(selected) {
							div class="grid gap-2" {
								Label for="{id}-alt" '{m.alt_text()}'
								key selected.id {
									Input id="{id}-alt" name=alt bind:value={altText} maxlength={500} aria-describedby="{id}-alt-hint"
								}
								p id="{id}-alt-hint" class="text-xs text-muted-foreground" '{m.alt_hint()}'
								if data.ai?.allowed && data.permissions?.media && describable(selected) {
									div class="flex flex-wrap items-center gap-2" {
										if altLocales.length > 1 {
											select(
												aria-label={m.ai_alt_language()}
												class="h-8 rounded-md border bg-background px-2 text-sm"
												bind:value={altLocale}
											) {
												each altLocales as l (l.code) {
													option value={l.code} '{l.code}'
												}
											}
										}
										Button type=button variant=outline size=sm disabled={describing} onclick={() => suggestAlt(selected!)} {
											SparklesIcon class="size-4"
											'{describing ? m.ai_alt_busy() : m.ai_alt_suggest()}'
										}
									}
								}
							}
						}
						key selected.id {
							div class="grid gap-2" {
								Label for="{id}-folder" '{m.media_folder()}'
								Input id="{id}-folder" name=folder value={selected.folder ?? ''} list="{id}-folders" maxlength={200} placeholder="blog/2026"
								datalist id="{id}-folders" {
									each data.folders as item (item.name) {
										option value={item.name}
									}
								}
							}
							div class="grid gap-2" {
								Label for="{id}-tags" '{m.media_tags()}'
								Input id="{id}-tags" name=tags value={selected.tags.join(', ')} aria-describedby="{id}-tags-hint"
								p id="{id}-tags-hint" class="text-xs text-muted-foreground" '{m.media_tags_hint()}'
							}
						}
						if data.permissions?.media {
							key selected.id {
								div class="grid gap-1" {
									label class="flex items-center gap-2 text-sm" {
										input type=checkbox name=private checked={selected.private}
										'{m.media_private()}'
									}
									p class="text-xs text-muted-foreground" '{m.media_private_hint()}'
								}
							}
						}
						if data.sites.length > 1 {
							if selected.site === null {
								p class="text-sm text-muted-foreground" '{m.shared_file_note()}'
							} else if data.permissions?.media {
								div class="grid gap-1" {
									label class="flex items-center gap-2 text-sm" {
										input type=checkbox name=shared
										'{m.share_with_all_sites()}'
									}
									p class="text-xs text-muted-foreground" '{m.share_with_all_sites_hint()}'
								}
							}
						}
						if data.permissions?.media {
							div class="flex gap-2" {
								Button type=submit '{m.save()}'
								if focal {
									Button type=button variant=ghost onclick={() => (focal = null)} '{m.reset_focal()}'
								}
							}
						}
					}

					div class="grid gap-2" {
						Label for="{id}-url" '{m.file_url()}'
						div class="flex gap-2" {
							Input id="{id}-url" readonly value={fullUrl(selected)} dir=ltr class="font-mono text-xs" aria-describedby={selected.private ? `${id}-url-hint` : undefined} onfocus={(e) => e.currentTarget.select()}
							Button variant=outline size=icon onclick={() => copy(fullUrl(selected!))} aria-label={m.copy()} {
								CopyIcon class="size-4"
							}
						}
						if selected.private {
							p id="{id}-url-hint" class="text-xs text-muted-foreground" '{m.file_url_private_hint()}'
						}
					}

					if data.permissions?.media {
						form(
							method=POST
							action="?/delete"
							use:enhance={() => async ({ result, update }) => {
								if (result.type === 'failure') confirmDelete = false;
								if (result.type === 'success') {
									toast.success(m.deleted());
									selectedId = null;
								}
								await update();
							}}
						) {
							input type=hidden name=id value={selected.id}
							if form?.used && form.id === selected.id {
								div class="mb-3 grid gap-2 rounded-md border border-destructive/40 p-3 text-sm" role=alert data-testid=media-in-use {
									p '{m.media_in_use({ name: selected.filename })}'
									ul class="grid gap-1" {
										each form.used.docs as item (`${item.collection}/${item.id}`) {
											@const source = data.collections.find((c) => c.slug === item.collection)
											li class="flex flex-wrap items-center gap-2" {
												span class="text-muted-foreground" '{source ? collectionLabel(source, false) : item.collection}'
												a href={localizeHref(resolve('/[collection]/[id]', { collection: item.collection, id: source?.single ? 'edit' : item.id }))} class="font-medium hover:underline" '{item.title === item.id ? m.untitled() : item.title}'
												if item.status === 'trashed' {
													Badge variant=outline '{m.media_in_use_trashed()}'
												} else {
													StatusBadge status={item.status}
												}
												span class="text-xs text-muted-foreground" dir=ltr '{item.fields.join(", ")}'
											}
										}
									}
									if form.used.total > form.used.docs.length {
										p class="text-muted-foreground" '{m.used_in_more({ count: form.used.total - form.used.docs.length })}'
									}
								}
							}
							if confirmDelete {
								p class="mb-2 text-sm" '{m.delete_file_description({ name: selected.filename })}'
								div class="flex gap-2" {
									Button type=submit variant=destructive '{m.delete()}'
									Button type=button variant=ghost onclick={() => (confirmDelete = false)} '{m.cancel()}'
								}
							} else {
								Button type=button variant=outline onclick={() => (confirmDelete = true)} '{m.delete_file()}'
							}
						}
					}
				}
			}
		}
	}

	UnsavedGuard bind:this={guard} form={canEdit ? sheetForm : null}
</template>
