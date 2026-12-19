<script lang="ts">
	import { page } from '$app/state';
	import LockIcon from '@lucide/svelte/icons/lock';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import { uploadFile, type MediaItem } from '#lib/media.js';
	import { m } from '#lib/paraglide/messages.js';

	/** A drop zone and file button; each file is uploaded on its own and listed with its outcome. */
	let {
		accept,
		onuploaded,
		folder = '',
		private: fixedPrivate,
	}: {
		/** The folder new files go into. */
		folder?: string;
		/** For the file input, like `image/*`. */
		accept?: string;
		onuploaded?: (item: MediaItem) => void;
		/** Whether new files are private. Without it, a checkbox asks. */
		private?: boolean;
	} = $props();

	const id = $props.id();
	let dragging = $state(false);
	// with several sites, a file belongs to the site being edited unless it is shared
	let shared = $state(false);
	let asPrivate = $state(false);
	let withSites = $derived(((page.data.sites as unknown[] | undefined)?.length ?? 0) > 1);
	let uploads = $state<{ key: number; name: string; result: Promise<MediaItem> }[]>([]);
	let next = 0;

	function start(files: FileList | null) {
		for (const file of files ?? []) {
			const result = uploadFile(file, shared, folder, fixedPrivate ?? asPrivate).then((item) => {
				onuploaded?.(item);
				return item;
			});
			uploads.unshift({ key: next++, name: file.name, result });
		}
	}

	const failure = (e: unknown) => ((e as { status?: number }).status === 413 ? m.file_too_large() : (e as Error).message);
</script>

<template lang="braceml">
	div(
		role=group
		aria-label={m.upload_files()}
		class="flex flex-col items-center gap-2 rounded-md border-2 border-dashed p-6 text-center text-sm text-muted-foreground transition-colors data-[dragging=true]:border-primary data-[dragging=true]:bg-primary/5"
		data-dragging={dragging}
		ondragover={(e) => {
			e.preventDefault();
			dragging = true;
		}}
		ondragleave={() => (dragging = false)}
		ondrop={(e) => {
			e.preventDefault();
			dragging = false;
			start(e.dataTransfer?.files ?? null);
		}}
	) {
		UploadIcon class="size-5"
		p {
			'{m.drop_here()} '
			label for="{id}-files" class="cursor-pointer font-medium text-foreground underline underline-offset-4" '{m.choose_files()}'
		}
		input(
			id="{id}-files"
			type=file
			multiple
			accept={accept}
			class="sr-only"
			onchange={(e) => {
				start(e.currentTarget.files);
				e.currentTarget.value = '';
			}}
		)
		if withSites {
			label class="flex items-center gap-2 text-foreground" {
				input type=checkbox bind:checked={shared}
				'{m.share_with_all_sites()}'
			}
		}
		if fixedPrivate === undefined {
			label class="flex items-center gap-2 text-foreground" {
				input type=checkbox bind:checked={asPrivate}
				'{m.media_upload_private()}'
			}
		} else if fixedPrivate {
			p class="flex items-center gap-1 text-xs" {
				LockIcon class="size-3"
				'{m.media_upload_private_fixed()}'
			}
		}
	}

	if uploads.length {
		ul class="mt-3 grid gap-1 text-sm" aria-live=polite {
			each uploads as upload (upload.key) {
				li {
					await upload.result {
						span class="text-muted-foreground" '{m.uploading({ name: upload.name })}'
					} then item {
						span '{m.uploaded({ name: item.filename })}'
					} catch error {
						span class="text-destructive" '{upload.name}: {failure(error)}'
					}
				}
			}
		}
	}
</template>
