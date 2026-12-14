<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { fieldLabel } from '@brace-cms/schema';
	import { cellText } from '#lib/fields.js';
	import { operatorsOf, shortFields } from '#lib/forms.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** The link to a submission remembers this list's filter and page, for the way back. */
	const detailHref = (id: string) => {
		const href = localizeHref(resolve('/forms/[slug]/[id]', { slug: data.form.slug, id }));
		return page.url.search ? href + '?back=' + encodeURIComponent(page.url.search.slice(1)) : href;
	};
	const select = 'h-9 rounded-md border bg-background px-3 text-sm';
	let columns = $derived(shortFields(data.form.fields).slice(0, 3));
	let filterable = $derived([
		...data.form.fields.filter((f) => operatorsOf(f).length).map((f) => ({ name: f.name, label: fieldLabel(f), ops: operatorsOf(f) })),
		{ name: 'createdAt', label: m.forms_received(), ops: operatorsOf('createdAt') },
	]);
	const operatorNames = { contains: m.forms_op_contains(), eq: m.forms_op_eq(), gt: m.forms_op_gt(), lt: m.forms_op_lt() };
	let current = $derived(data.filters[0]);
	let chosen = $state(untrack(() => data.filters[0]?.field ?? ''));
	let ops = $derived(filterable.find((f) => f.name === chosen)?.ops ?? []);
	let pages = $derived(Math.max(Math.ceil(data.list.total / data.list.limit), 1));
	const date = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC';
	const pageLink = (number: number) => {
		const query = new URLSearchParams(page.url.searchParams.toString());
		query.set('page', String(number));
		return `?${query}`;
	};
	let path = $derived(resolve('/forms/[slug]', { slug: data.form.slug }));
	let exportHref = $derived(resolve('/forms/[slug]/export', { slug: data.form.slug }) + page.url.search);
</script>

<template lang="braceml">
	svelte:head > title '{data.form.label ?? data.form.slug} · {m.app_name()}'

	div class="flex flex-wrap items-center justify-between gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{data.form.label ?? data.form.slug}'
		if data.list.total {
			Button variant=outline href={exportHref} data-sveltekit-reload download '{m.forms_export()}'
		}
	}
	if data.form.retentionDays {
		p class="mt-1 text-muted-foreground" '{m.forms_retention({ days: data.form.retentionDays })}'
	}

	form method=GET class="mt-6 flex flex-wrap items-center gap-2" {
		select name=field class={select} aria-label={m.forms_field()} bind:value={chosen} {
			option value="" '{m.select_placeholder()}'
			each filterable as field (field.name) {
				option value={field.name} '{field.label}'
			}
		}
		select name=op class={select} aria-label={m.forms_condition()} {
			each ops as op (op) {
				option value={op} selected={current?.op === op} '{operatorNames[op]}'
			}
		}
		Input name=value class="w-60" aria-label={m.forms_value()} value={current?.value ?? ''}
		Button type=submit variant=secondary '{m.apply()}'
		if data.filters.length {
			a href={localizeHref(path)} class="text-sm text-muted-foreground underline" '{m.forms_clear()}'
		}
	}

	div class="mt-4 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.forms_received()}'
				each columns as field (field.name) {
					TableHead '{fieldLabel(field)}'
				}
			}
			TableBody {
				each data.list.docs as doc (doc.id) {
					TableRow {
						TableCell class="whitespace-nowrap" {
							a class="underline-offset-4 hover:underline" href={detailHref(doc.id)} '{date(doc.createdAt)}'
						}
						each columns as field (field.name) {
							TableCell class="max-w-60 truncate" '{cellText(field, doc[field.name])}'
						}
					}
				} else {
					TableRow > TableCell colspan={columns.length + 1} class="h-24 text-center text-muted-foreground" '{m.no_entries()}'
				}
			}
		}
	}
	if pages > 1 {
		nav class="mt-4 flex items-center justify-end gap-3 text-sm" {
			span class="text-muted-foreground" '{m.page_of({ page: data.list.page, pages })}'
			if data.list.page > 1 {
				a class="underline" href={pageLink(data.list.page - 1)} '{m.previous()}'
			}
			if data.list.page < pages {
				a class="underline" href={pageLink(data.list.page + 1)} '{m.next()}'
			}
		}
	}
</template>
