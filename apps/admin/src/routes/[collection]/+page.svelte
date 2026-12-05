<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { collectionLabel, fieldLabel, type Field } from '@brace-cms/schema';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button, buttonVariants } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { can } from '#lib/permissions.js';
	import { cellText, entryTitle, listColumns, stageText, titleField } from '#lib/fields.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { Doc } from '#lib/server/api.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let collection = $derived(data.collection);
	let title = $derived(titleField(collection));
	let columns = $derived(listColumns(collection));
	let headers = $derived(
		[title, ...columns.map((c) => c.name), 'updatedAt'].filter((n): n is string => !!n),
	);
	let pages = $derived(Math.max(1, Math.ceil(data.list.total / data.list.limit)));
	let sortName = $derived(data.sort.replace(/^-/, ''));
	let sortDesc = $derived(data.sort.startsWith('-'));

	let pendingDelete = $state<Doc | null>(null);
	// an entry other entries point to, waiting to be deleted anyway
	let forcing = $state<{ doc: Doc; count: number } | null>(null);

	/** The current URL with some query values replaced; null removes one. */
	function withQuery(changes: Record<string, string | null>) {
		const params = new URLSearchParams(page.url.searchParams);
		for (const [key, value] of Object.entries(changes)) {
			if (value === null) params.delete(key);
			else params.set(key, value);
		}
		const search = params.toString();
		const list = resolve('/[collection]', { collection: collection.slug });
		return localizeHref(list) + (search ? `?${search}` : '');
	}

	// keep the list's sort, search and page after deleting
	let deleteAction = $derived(
		'?' + [page.url.searchParams.toString(), '/delete'].filter(Boolean).join('&'),
	);

	const sortHref =(name: string) =>
		withQuery({ sort: sortName === name && !sortDesc ? `-${name}` : name, page: null });

	const editHref = (id: string) =>
		localizeHref(resolve('/[collection]/[id]', { collection: collection.slug, id }));

	const fieldNamed = (name: string) => collection.fields.find((f) => f.name === name);

	function relationText(field: Field, value: unknown) {
		if (field.type !== 'relation' || value == null || typeof value !== 'object') return undefined;
		const target = data.collections.find((c) => c.slug === field.to);
		return target ? entryTitle(target, value as Doc, m.untitled()) : undefined;
	}

	let dateFormat = $derived(
		new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }),
	);
</script>

<template lang="braceml">
	div class="flex flex-wrap items-center gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{collectionLabel(collection)}'
		if data.canCreate {
			a href={editHref('new')} class={buttonVariants({ class: 'ms-auto' })} {
				PlusIcon
				'{m.new_entry({ name: collectionLabel(collection, false) })}'
			}
		}
	}

	if title {
		form method=GET class="mt-4 flex max-w-md gap-2" role=search {
			Input type=search name=q value={data.q} placeholder={m.search_placeholder({ field: title })} aria-label={m.search()}
			if data.sort !== '-updatedAt' {
				input type=hidden name=sort value={data.sort}
			}
			Button type=submit variant=outline '{m.search()}'
		}
	}

	if collection.workflow {
		nav aria-label={m.stage()} class="mt-4 flex flex-wrap gap-1 text-sm" {
			a href={withQuery({ stage: null, page: null })} class="rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground" aria-current={data.stage === ''} '{m.all_stages()}'
			each collection.workflow.stages as stage (stage.name) {
				a href={withQuery({ stage: stage.name, page: null })} class="rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground" aria-current={data.stage === stage.name} '{stageText(collection, stage.name)}'
			}
		}
	}

	div class="mt-4 rounded-md border" {
		Table {
			TableHeader > TableRow {
				each headers as name (name) {
					@const field = fieldNamed(name)
					TableHead aria-sort={sortName === name ? (sortDesc ? 'descending' : 'ascending') : undefined} {
						a href={sortHref(name)} class="inline-flex items-center gap-1 hover:text-foreground" {
							'{field ? fieldLabel(field) : m.updated()}'
							if sortName === name {
								if sortDesc {
									ArrowDownIcon class="size-3"
								} else {
									ArrowUpIcon class="size-3"
								}
							}
						}
					}
				}
				TableHead '{m.status()}'
				if collection.workflow {
					TableHead '{m.stage()}'
				}
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.list.docs as doc (doc.id) {
					TableRow {
						if title {
							TableCell class="font-medium" > a href={editHref(doc.id)} class="hover:underline" '{entryTitle(collection, doc, m.untitled())}'
						}
						each columns as field (field.name) {
							TableCell class="text-muted-foreground" '{cellText(field, doc[field.name], relationText(field, doc[field.name]))}'
						}
						TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(doc.updatedAt))}'
						TableCell > StatusBadge status={doc.status}
						if collection.workflow {
							TableCell class="whitespace-nowrap text-muted-foreground" '{stageText(collection, doc.stage)}'
						}
						TableCell class="text-end" {
							if can(data.permissions, data.user?.id, collection.slug, 'delete', doc) {
								Button variant=ghost size=icon aria-label={m.delete()} onclick={() => (pendingDelete = doc)} {
									Trash2Icon class="size-4"
								}
							}
						}
					}
				} else {
					TableRow > TableCell colspan={headers.length + (collection.workflow ? 3 : 2)} class="h-24 text-center text-muted-foreground" {
						if data.q {
							'{m.no_matches({ q: data.q })}'
						} else {
							'{m.no_entries()}'
						}
					}
				}
			}
		}
	}

	if pages > 1 {
		nav class="mt-4 flex items-center justify-end gap-2 text-sm" {
			span class="me-2 text-muted-foreground" '{m.page_of({ page: data.list.page, pages })}'
			if data.list.page > 1 {
				a href={withQuery({ page: String(data.list.page - 1) })} class={buttonVariants({ variant: 'outline', size: 'sm' })} '{m.previous()}'
			}
			if data.list.page < pages {
				a href={withQuery({ page: String(data.list.page + 1) })} class={buttonVariants({ variant: 'outline', size: 'sm' })} '{m.next()}'
			}
		}
	}

	AlertDialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) pendingDelete = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.delete_title()}'
				AlertDialogDescription "{m.delete_description({ title: pendingDelete ? entryTitle(collection, pendingDelete, m.untitled()) : '' })}"
			}
			form(
				method=POST
				action={deleteAction}
				use:enhance={() => async ({ result, update }) => {
					const doc = pendingDelete;
					pendingDelete = null;
					if (result.type === 'success') toast.success(m.deleted());
					else if (result.type === 'failure' && result.data?.referenced && doc) forcing = { doc, count: Number(result.data.referenced) };
					else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
					await update();
				}}
			) {
				input type=hidden name=id value={pendingDelete?.id}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.delete()}'
				}
			}
		}
	}

	AlertDialog open={forcing !== null} onOpenChange={(open) => { if (!open) forcing = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.delete_referenced_title()}'
				AlertDialogDescription "{m.delete_referenced_description({ title: forcing ? entryTitle(collection, forcing.doc, m.untitled()) : '', count: forcing?.count ?? 0 })}"
			}
			form(
				method=POST
				action={deleteAction}
				use:enhance={() => async ({ result, update }) => {
					forcing = null;
					if (result.type === 'success') toast.success(m.deleted());
					else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
					await update();
				}}
			) {
				input type=hidden name=id value={forcing?.doc.id}
				input type=hidden name=force value="1"
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.delete_anyway()}'
				}
			}
		}
	}
</template>
