<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Button, buttonVariants } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { AuditEntry } from './+page.server';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const id = $props.id();
	// the first part of an action, to filter by: entry, media, user, auth…
	const areas = ['entry', 'schedule', 'media', 'release', 'user', 'auth', 'key', 'webhook', 'backup'];
	let pages = $derived(Math.max(1, Math.ceil(data.list.total / data.list.limit)));
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'medium' }));

	/** The current URL with some query values replaced; null removes one. */
	function withQuery(changes: Record<string, string | null>) {
		const params = new URLSearchParams(page.url.searchParams);
		for (const [key, value] of Object.entries(changes)) {
			if (value === null) params.delete(key);
			else params.set(key, value);
		}
		const search = params.toString();
		return localizeHref(resolve('/audit')) + (search ? `?${search}` : '');
	}

	/** Where an entry of a collection is edited; other targets, such as keys, have no link. */
	function targetHref(entry: AuditEntry) {
		const collection = data.collections.find((c) => c.slug === entry.collection);
		if (!collection || !entry.entryId || entry.action === 'entry.delete') return null;
		const id = collection.single ? 'edit' : entry.entryId;
		return localizeHref(resolve('/[collection]/[id]', { collection: collection.slug, id }));
	}

	/** The details as short text: the fields that changed, or the rest as `key: value`. */
	function detailsText(details: AuditEntry['details']) {
		if (!details) return '';
		return Object.entries(details)
			.map(([key, value]) => `${key}: ${Array.isArray(value) && value.every((v) => typeof v === 'string') ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
			.join(' · ');
	}

	const who = (entry: AuditEntry) => entry.actor.name ?? (entry.actor.type === 'system' ? m.audit_system() : m.audit_anonymous());
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_audit()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_audit()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.audit_intro()}'

	form method=GET class="mt-6 flex flex-wrap items-end gap-3" {
		div class="grid gap-1" {
			Label for="{id}-action" class="text-xs" '{m.audit_action()}'
			select id="{id}-action" name=action class="h-9 rounded-md border bg-transparent px-2 text-sm" {
				option value="" '{m.audit_all()}'
				each areas as area (area) {
					option value={area} selected={data.filters.action === area} '{area}'
				}
				if data.filters.action && !areas.includes(data.filters.action) {
					option value={data.filters.action} selected '{data.filters.action}'
				}
			}
		}
		div class="grid gap-1" {
			Label for="{id}-actor" class="text-xs" '{m.audit_who()}'
			Input id="{id}-actor" name=actor value={data.filters.actor ?? ''} class="w-56"
		}
		if data.filters.collection {
			input type=hidden name=collection value={data.filters.collection}
		}
		if data.filters.entry {
			input type=hidden name=entry value={data.filters.entry}
		}
		Button type=submit variant=outline '{m.search()}'
		if Object.keys(data.filters).length {
			a href={localizeHref(resolve('/audit'))} class={buttonVariants({ variant: 'ghost' })} '{m.audit_clear()}'
		}
	}
	if data.filters.entry {
		p class="mt-3 text-sm text-muted-foreground" '{m.audit_for_entry({ collection: data.filters.collection ?? "", id: data.filters.entry })}'
	}

	div class="mt-4 overflow-x-auto rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.audit_when()}'
				TableHead '{m.audit_who()}'
				TableHead '{m.audit_action()}'
				TableHead '{m.audit_target()}'
				TableHead '{m.audit_details()}'
				TableHead '{m.audit_from()}'
			}
			TableBody {
				each data.list.docs as entry (entry.id) {
					@const href = targetHref(entry)
					TableRow {
						TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(entry.at))}'
						TableCell {
							'{who(entry)}'
						}
						TableCell > code class="text-xs" '{entry.action}'
						TableCell class="text-sm" {
							if href {
								a href={href} class="hover:underline" '{entry.collection}'
							} else if entry.collection {
								'{entry.collection}'
							}
						}
						TableCell class="max-w-md text-sm text-muted-foreground" '{detailsText(entry.details)}'
						TableCell class="whitespace-nowrap text-xs text-muted-foreground" title={entry.userAgent ?? ''} dir=ltr '{entry.ip ?? ""}'
					}
				} else {
					TableRow > TableCell colspan={6} class="h-24 text-center text-muted-foreground" '{m.audit_empty()}'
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
</template>
