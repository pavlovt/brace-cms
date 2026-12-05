<script lang="ts">
	import { deserialize, enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import GripVerticalIcon from '@lucide/svelte/icons/grip-vertical';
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

	// moving by hand only makes sense when every entry is shown in its place
	let movable = $derived(!!collection.orderable && data.sort === 'order' && !data.q && !data.stage);
	const parentOf = (doc: Doc) => (doc.parent as Doc | string | null | undefined) ?? null;
	const parentId = (doc: Doc) => {
		const parent = parentOf(doc);
		return typeof parent === 'string' ? parent : (parent?.id ?? null);
	};
	/** The rows to show: a tree that fits on the page as parents followed by their children. */
	let rows = $derived.by(() => {
		const docs = data.list.docs;
		if (!collection.tree || data.sort !== 'order' || data.list.total > docs.length) return docs.map((doc) => ({ doc, depth: 0 }));
		const ids = new Set(docs.map((d) => d.id));
		const out: { doc: Doc; depth: number }[] = [];
		const add = (under: string | null, depth: number) => {
			for (const doc of docs) {
				const parent = parentId(doc);
				if ((parent !== null && ids.has(parent) ? parent : null) !== under) continue;
				out.push({ doc, depth });
				add(doc.id, depth + 1);
			}
		};
		add(null, 0);
		return out;
	});

	let dragged = $state<Doc | null>(null);
	// an entry moves among those with the same parent; the form changes the parent
	const siblings = (a: Doc, b: Doc) => a.id !== b.id && (!collection.tree || parentId(a) === parentId(b));

	async function moveTo(doc: Doc, other: Doc, where: 'before' | 'after') {
		const body = new FormData();
		body.set('id', doc.id);
		body.set('other', other.id);
		body.set('where', where);
		const result = deserialize(await (await fetch('?/move', { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } })).text());
		if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
		await invalidateAll();
	}

	/** Dropping onto a row further down puts the entry after it, further up before it. */
	function drop(target: Doc) {
		const doc = dragged;
		dragged = null;
		if (!doc || !siblings(doc, target)) return;
		const at = (d: Doc) => rows.findIndex((r) => r.doc.id === d.id);
		moveTo(doc, target, at(doc) < at(target) ? 'after' : 'before');
	}

	/** The arrow keys on the handle, for those who don't drag. */
	function moveKey(e: KeyboardEvent, doc: Doc) {
		if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
		e.preventDefault();
		const up = e.key === 'ArrowUp';
		const same = rows.map((r) => r.doc).filter((d) => d.id === doc.id || siblings(doc, d));
		const other = same[same.findIndex((d) => d.id === doc.id) + (up ? -1 : 1)];
		if (other) moveTo(doc, other, up ? 'before' : 'after');
	}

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
			if data.sort !== data.defaultSort {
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
				if movable {
					TableHead class="w-0" > span class="sr-only" '{m.order()}'
				}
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
				each rows as { doc, depth } (doc.id) {
					TableRow(
						class={dragged?.id === doc.id ? 'opacity-50' : ''}
						ondragover={(e: DragEvent) => { if (dragged && siblings(dragged, doc)) e.preventDefault(); }}
						ondrop={(e: DragEvent) => { e.preventDefault(); drop(doc); }}
					) {
						if movable {
							TableCell {
								if can(data.permissions, data.user?.id, collection.slug, 'update', doc) {
									button(
										type=button
										class="cursor-grab p-1 text-muted-foreground active:cursor-grabbing"
										draggable=true
										aria-label={m.move_entry({ title: entryTitle(collection, doc, m.untitled()) })}
										ondragstart={(e) => {
											dragged = doc;
											e.dataTransfer?.setData('text/plain', doc.id);
										}}
										ondragend={() => (dragged = null)}
										onkeydown={(e) => moveKey(e, doc)}
									) {
										GripVerticalIcon class="size-4"
									}
								}
							}
						}
						if title {
							TableCell class="font-medium" {
								a href={editHref(doc.id)} class="hover:underline" style="margin-inline-start: {depth * 1.5}rem" '{entryTitle(collection, doc, m.untitled())}'
							}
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
					TableRow > TableCell colspan={headers.length + (collection.workflow ? 3 : 2) + (movable ? 1 : 0)} class="h-24 text-center text-muted-foreground" {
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
