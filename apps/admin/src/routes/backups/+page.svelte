<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { BackupInfo } from './+page.server';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let busy = $state(false);
	let pendingDelete = $state<BackupInfo | null>(null);

	let dateFormat = $derived(
		new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }),
	);
	let sizeFormat = $derived(
		new Intl.NumberFormat(getLocale(), { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 0 }),
	);
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_backups()} · {m.app_name()}'

	div class="flex flex-wrap items-center gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{m.nav_backups()}'
		form(
			method=POST
			action="?/create"
			class="ms-auto"
			use:enhance={() => {
				busy = true;
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'success') toast.success(m.backup_made());
					else toast.error(m.backup_failed());
					await update();
				};
			}}
		) {
			Button type=submit disabled={busy} '{busy ? m.backing_up() : m.back_up_now()}'
		}
	}
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.backups_intro()}'

	div class="mt-6 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.created()}'
				TableHead '{m.size()}'
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.backups as backup (backup.name) {
					TableRow {
						TableCell {
							span class="whitespace-nowrap" '{dateFormat.format(new Date(backup.createdAt))}'
							span class="ms-2 font-mono text-xs text-muted-foreground" dir=ltr '{backup.name}'
						}
						TableCell class="whitespace-nowrap text-muted-foreground" '{sizeFormat.format(Math.max(1, Math.round(backup.size / 1024)))}'
						TableCell class="text-end" {
							a(
								href={resolve('/backups/[name]', { name: backup.name })}
								download={backup.name}
								data-sveltekit-reload
								class="inline-flex size-9 items-center justify-center rounded-md hover:bg-muted"
								aria-label="{m.download()}: {backup.name}"
							) {
								DownloadIcon class="size-4"
							}
							Button variant=ghost size=icon aria-label="{m.delete()}: {backup.name}" onclick={() => (pendingDelete = backup)} {
								Trash2Icon class="size-4"
							}
						}
					}
				} else {
					TableRow > TableCell colspan={3} class="h-24 text-center text-muted-foreground" '{m.no_backups()}'
				}
			}
		}
	}
	AlertDialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) pendingDelete = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.backup_delete_title()}'
				AlertDialogDescription '{m.backup_delete_description({ name: pendingDelete?.name ?? "" })}'
			}
			form(
				method=POST
				action="?/remove"
				use:enhance={() => async ({ result, update }) => {
					pendingDelete = null;
					if (result.type === 'success') toast.success(m.deleted());
					else toast.error(m.something_wrong());
					if (result.type === 'success' || result.type === 'failure') await invalidateAll();
					else await update();
				}}
			) {
				input type=hidden name=name value={pendingDelete?.name}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.delete()}'
				}
			}
		}
	}
</template>
