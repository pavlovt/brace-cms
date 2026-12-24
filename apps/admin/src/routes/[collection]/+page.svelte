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
	import CloudIcon from '@lucide/svelte/icons/cloud';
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
	import { cellText, entryTitle, listable, listColumns, stageText, titleField } from '#lib/fields.js';
	import { m } from '#lib/paraglide/messages.js';
	import { languageName, statusDot, translationStatuses, translationText } from '#lib/translations.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { Doc } from '#lib/server/api.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let collection = $derived(data.collection);
	let title = $derived(titleField(collection));
	let columns = $derived(listColumns(collection, data.columns));
	let headers = $derived(
		[title, ...columns.map((c) => c.name), 'updatedAt'].filter((n): n is string => !!n),
	);
	let pages = $derived(Math.max(1, Math.ceil(data.list.total / data.list.limit)));
	let sortName = $derived(data.sort.replace(/^-/, ''));
	let sortDesc = $derived(data.sort.startsWith('-'));

	let pendingDelete = $state<Doc | null>(null);
	// an entry other entries point to, waiting to be deleted anyway
	let forcing = $state<{ doc: Doc; count: number } | null>(null);
	let confirmingPurge = $state(false);
	let purging = $state(false);

	/** The current URL with some query values replaced; null removes one. */
	function withQuery(changes: Record<string, string | null>) {
		const params = new URLSearchParams(page.url.searchParams.toString());
		for (const [key, value] of Object.entries(changes)) {
			if (value === null) params.delete(key);
			else params.set(key, value);
		}
		const search = params.toString();
		const list = resolve('/[collection]', { collection: collection.slug });
		return localizeHref(list) + (search ? `?${search}` : '');
	}

	// keep the list's sort, search and page after an action
	const actionUrl = (name: string) => '?' + [page.url.searchParams.toString(), `/${name}`].filter(Boolean).join('&');
	let deleteAction = $derived(actionUrl('delete'));

	// the ticked entries; a new list starts with none
	let selected = $derived.by<string[]>(() => (data.list, []));
	const toggle = (id: string, on: boolean) => (selected = on ? [...selected, id] : selected.filter((other) => other !== id));
	let allSelected = $derived(data.list.docs.length > 0 && data.list.docs.every((d) => selected.includes(d.id)));
	let bulkAction = $state('publish');
	let bulkForm = $state<HTMLFormElement | null>(null);
	let confirmingTrash = $state(false);
	let trashConfirmed = false;
	let settable = $derived(
		collection.fields.filter((f) => ['text', 'textarea', 'number', 'boolean', 'select'].includes(f.type) && !f.unique && !f.localized),
	);
	let languages = $derived(Object.keys(data.translations));
	let setName = $state('');
	let setField = $derived(settable.find((f) => f.name === setName) ?? settable[0]);
	const viewHref = (view: { query: string; columns: string[] }) => {
		const params = new URLSearchParams(view.query);
		if (view.columns.length) params.set('columns', view.columns.join(','));
		const list = localizeHref(resolve('/[collection]', { collection: collection.slug }));
		return params.size ? `${list}?${params}` : list;
	};
	const control = 'h-9 rounded-md border bg-background px-2 text-sm';

	const sortHref =(name: string) =>
		withQuery({ sort: sortName === name && !sortDesc ? `-${name}` : name, page: null });

	const editHref = (id: string) =>
		localizeHref(resolve('/[collection]/[id]', { collection: collection.slug, id }));

	const fieldNamed = (name: string) => collection.fields.find((f) => f.name === name);

	// moving by hand only makes sense when every entry is shown in its place
	let movable = $derived(!!collection.orderable && data.sort === 'order' && !data.q && !data.stage && !data.translation);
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
		try {
			const result = deserialize(await (await fetch('?/move', { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } })).text());
			if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
			else if (result.type === 'error') toast.error(m.request_failed());
		} catch {
			toast.error(m.request_failed());
		}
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
		div class="ms-auto flex flex-wrap items-center gap-2" {
			if data.canPurge {
				Button variant=outline disabled={purging} onclick={() => (confirmingPurge = true)} {
					CloudIcon
					'{purging ? m.cache_purging() : m.cache_purge_collection()}'
				}
			}
			if data.canCreate {
				a href={editHref('new')} class={buttonVariants()} {
					PlusIcon
					'{m.new_entry({ name: collectionLabel(collection, false) })}'
				}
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

	if languages.length {
		nav aria-label={m.translations()} class="mt-4 grid gap-1 text-sm" {
			each languages as code (code) {
				div class="flex flex-wrap items-center gap-1" {
					span class="me-1 min-w-20 font-medium" '{languageName(code)}'
					each translationStatuses.filter((s) => data.translations[code][s] > 0 || data.translation === `${code}:${s}`) as status (status) {
						@const value = `${code}:${status}`
						a href={withQuery({ translation: data.translation === value ? null : value, page: null })} class="inline-flex items-center gap-1.5 rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground" aria-current={data.translation === value} {
							span class={statusDot} data-status={status} aria-hidden=true
							'{translationText(status)}: {data.translations[code][status]}'
						}
					}
				}
			}
			if data.translation {
				a href={withQuery({ translation: null, page: null })} class="justify-self-start rounded px-2 py-1 underline" '{m.translations_all()}'
			}
		}
	}

	div class="mt-4 flex flex-wrap items-center gap-2 text-sm" {
		each data.views as view (view.id) {
			span class="flex items-center rounded-md border" {
				a href={viewHref(view)} class="px-2 py-1 hover:bg-muted" '{view.name}'
				if !view.shared || data.permissions?.admin {
					form method=POST action={actionUrl('removeView')} use:enhance {
						input type=hidden name=id value={view.id}
						button type=submit class="px-1.5 py-1 text-muted-foreground hover:text-foreground" aria-label="{m.remove_view()}: {view.name}" '×'
					}
				}
			}
		}
		details class="relative ms-auto" {
			summary class="cursor-pointer rounded-md border px-2 py-1" '{m.columns()}'
			form method=POST action={actionUrl('columns')} class="absolute end-0 z-10 mt-1 grid min-w-48 gap-1 rounded-md border bg-popover p-3 shadow-md" {
				each listable(collection) as field (field.name) {
					label class="flex items-center gap-2" {
						input type=checkbox name=column value={field.name} checked={columns.some((c) => c.name === field.name)}
						'{fieldLabel(field)}'
					}
				}
				Button type=submit size=sm class="mt-2" '{m.apply()}'
			}
		}
		details class="relative" {
			summary class="cursor-pointer rounded-md border px-2 py-1" '{m.save_view()}'
			form(
				method=POST
				action={actionUrl('saveView')}
				class="absolute end-0 z-10 mt-1 grid min-w-56 gap-2 rounded-md border bg-popover p-3 shadow-md"
				use:enhance={() => async ({ result, update }) => {
					if (result.type === 'success') toast.success(m.view_saved());
					else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
					await update();
				}}
			) {
				Input name=name required maxlength={100} placeholder={m.view_name()} aria-label={m.view_name()}
				if data.permissions?.admin {
					label class="flex items-center gap-2" {
						input type=checkbox name=shared
						'{m.view_shared()}'
					}
				}
				Button type=submit size=sm '{m.save_view()}'
			}
		}
	}

	if selected.length {
		form(
			method=POST
			action={actionUrl('bulk')}
			class="mt-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted p-2 text-sm"
			bind:this={bulkForm}
			use:enhance={({ cancel }) => {
				// moving to the trash asks first; the answer submits the form again
				if (bulkAction === 'trash' && !trashConfirmed) {
					cancel();
					confirmingTrash = true;
					return;
				}
				trashConfirmed = false;
				return async ({ result, update }) => {
					if (result.type === 'success') {
						const { done, failed } = result.data!.bulk as { done: number; failed: number };
						if (done) toast.success(m.bulk_done({ count: done }));
						if (failed) toast.error(m.bulk_failed({ count: failed }));
					} else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.bulk_failed({ count: selected.length })));
					await update();
				};
			}}
		) {
			each selected as id (id) {
				input type=hidden name=id value={id}
			}
			span class="me-1 font-medium" '{m.selected_count({ count: selected.length })}'
			select name=action class={control} aria-label={m.actions()} bind:value={bulkAction} {
				option value=publish '{m.publish()}'
				option value=unpublish '{m.unpublish()}'
				if collection.workflow {
					option value=stage '{m.stage()}'
				}
				if settable.length {
					option value=set '{m.set_field()}'
				}
				if languages.length {
					if data.canTranslate {
						option value=translate '{m.translate()}'
					}
					option value=approve '{m.translate_approve()}'
				}
				option value=trash '{m.move_to_trash()}'
			}
			if bulkAction === 'translate' || bulkAction === 'approve' {
				select name=locale class={control} aria-label={m.locales_label()} {
					each languages as code (code) {
						option value={code} selected={data.translation.startsWith(`${code}:`)} '{languageName(code)}'
					}
				}
			}
			if bulkAction === 'translate' {
				label class="flex items-center gap-2" {
					input type=checkbox name=outdated
					'{m.bulk_translate_outdated()}'
				}
			}
			if bulkAction === 'stage' && collection.workflow {
				select name=stage class={control} aria-label={m.stage()} {
					each collection.workflow.stages as stage (stage.name) {
						option value={stage.name} '{stageText(collection, stage.name)}'
					}
				}
			}
			if bulkAction === 'set' && setField {
				select name=field class={control} aria-label={m.set_field()} value={setField.name} onchange={(e) => (setName = e.currentTarget.value)} {
					each settable as field (field.name) {
						option value={field.name} '{fieldLabel(field)}'
					}
				}
				input type=hidden name=type value={setField.type}
				if setField.type === 'boolean' {
					select name=value class={control} aria-label={fieldLabel(setField)} {
						option value=true '{m.yes()}'
						option value=false '{m.no()}'
					}
				} else if setField.type === 'select' {
					select name=value class={control} aria-label={fieldLabel(setField)} {
						each setField.options as choice (choice.value) {
							option value={choice.value} '{choice.label}'
						}
					}
				} else {
					Input name=value type={setField.type === 'number' ? 'number' : 'text'} step=any class="w-56" aria-label={fieldLabel(setField)}
				}
			}
			Button type=submit size=sm '{m.apply()}'
		}
	}

	div class="mt-3 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead class="w-0" {
					input(
						type=checkbox
						checked={allSelected}
						aria-label={m.select_all()}
						onchange={(e) => (selected = e.currentTarget.checked ? data.list.docs.map((d) => d.id) : [])}
					)
				}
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
						TableCell {
							input(
								type=checkbox
								checked={selected.includes(doc.id)}
								aria-label="{m.select_all()}: {entryTitle(collection, doc, m.untitled())}"
								onchange={(e) => toggle(doc.id, e.currentTarget.checked)}
							)
						}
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
							TableCell class="text-muted-foreground" '{cellText(field, doc[field.name], relationText(field, doc[field.name]), getLocale())}'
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
					TableRow > TableCell colspan={headers.length + (collection.workflow ? 4 : 3) + (movable ? 1 : 0)} class="h-24 text-center text-muted-foreground" {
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

	AlertDialog open={confirmingTrash} onOpenChange={(open) => (confirmingTrash = open)} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.confirm_title()}'
				AlertDialogDescription '{m.bulk_trash_confirm({ count: selected.length })}'
			}
			AlertDialogFooter {
				AlertDialogCancel type=button '{m.cancel()}'
				Button type=button variant=destructive onclick={() => { trashConfirmed = true; confirmingTrash = false; bulkForm?.requestSubmit(); }} '{m.move_to_trash()}'
			}
		}
	}

	AlertDialog open={confirmingPurge} onOpenChange={(open) => (confirmingPurge = open)} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.cache_purge_collection_title({ name: collectionLabel(collection) })}'
				AlertDialogDescription '{m.cache_purge_collection_confirm()}'
			}
			form(
				method=POST
				action={actionUrl('purge')}
				use:enhance={() => {
					purging = true;
					return async ({ result, update }) => {
						purging = false;
						confirmingPurge = false;
						if (result.type === 'success') toast.success(m.cache_purge_queued());
						else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
						else toast.error(m.cache_purge_failed());
						await update();
					};
				}}
			) {
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.cache_purge_collection()}'
				}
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
