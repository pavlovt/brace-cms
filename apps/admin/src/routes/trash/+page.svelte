<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { collectionLabel } from '@brace-cms/schema';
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
	import type { TrashedEntry } from './+page.server';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// an entry to remove for good, or all of them
	let removing = $state<TrashedEntry | 'all' | null>(null);
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));

	const nameOf = (slug: string) => {
		const collection = data.collections.find((c) => c.slug === slug);
		return collection ? collectionLabel(collection) : slug;
	};

	const report = (done: string): SubmitFunction => () => async ({ result, update }) => {
		removing = null;
		if (result.type === 'success') toast.success(done);
		else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
		await update();
	};
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_trash()} · {m.app_name()}'

	div class="flex flex-wrap items-center gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{m.nav_trash()}'
		if data.permissions?.admin && data.entries.length {
			Button variant=outline class="ms-auto" onclick={() => (removing = 'all')} '{m.empty_trash()}'
		}
	}
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.trash_intro()}'

	div class="mt-6 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.trash_entry()}'
				TableHead '{m.trash_collection()}'
				TableHead '{m.trash_deleted()}'
				TableHead '{m.trash_until()}'
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.entries as entry (`${entry.collection}/${entry.id}`) {
					TableRow {
						TableCell class="font-medium" > bdi '{entry.title}'
						TableCell class="text-muted-foreground" '{nameOf(entry.collection)}'
						TableCell class="text-muted-foreground" '{dateFormat.format(new Date(entry.deletedAt))}{entry.deletedBy ? ` · ${entry.deletedBy}` : ""}'
						TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(entry.expiresAt))}'
						TableCell {
							div class="flex justify-end gap-2" {
								form method=POST action="?/restore" use:enhance={report(m.restored_from_trash())} {
									input type=hidden name=collection value={entry.collection}
									input type=hidden name=id value={entry.id}
									Button type=submit variant=outline size=sm aria-label="{m.trash_restore()}: {entry.title}" '{m.trash_restore()}'
								}
								if data.permissions?.admin {
									Button variant=ghost size=sm onclick={() => (removing = entry)} '{m.delete_forever()}'
								}
							}
						}
					}
				} else {
					TableRow > TableCell colspan={5} class="h-24 text-center text-muted-foreground" '{m.trash_empty()}'
				}
			}
		}
	}

	AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) removing = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{removing === "all" ? m.empty_trash() : m.delete_forever()}'
				AlertDialogDescription '{m.delete_forever_description()}'
			}
			form method=POST action={removing === 'all' ? '?/empty' : '?/remove'} use:enhance={report(m.deleted())} {
				if removing && removing !== 'all' {
					input type=hidden name=collection value={removing.collection}
					input type=hidden name=id value={removing.id}
				}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.delete_forever()}'
				}
			}
		}
	}
</template>
