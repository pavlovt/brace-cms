<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import { collectionLabel } from '@brace-cms/schema';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import EntryFields from '#lib/components/EntryFields.svelte';
	import HistoryPanel from '#lib/components/HistoryPanel.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { entryTitle } from '#lib/fields.js';
	import { m } from '#lib/paraglide/messages.js';
	import { page } from '$app/state';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let collection = $derived(data.collection);
	// after a failed save, show what was sent rather than the stored entry
	let values = $derived<Record<string, unknown>>((form && 'values' in form ? form.values : null) ?? data.doc ?? {});
	let issues = $derived<Record<string, string[]>>((form && 'issues' in form ? form.issues : null) ?? {});
	let heading = $derived(
		collection.single
			? collectionLabel(collection, false)
			: data.doc
				? m.edit_entry({ name: entryTitle(collection, data.doc, m.untitled()) })
				: m.new_entry({ name: collectionLabel(collection, false) }),
	);
	let saving = $state(false);
	let showHistory = $state(false);

	// Autosave, for entries that exist: "saved" also brings the status the save gave the entry,
	// since the page doesn't reload while you type
	type Autosave = { state: 'idle' | 'saving' | 'invalid' | 'failed' } | { state: 'saved'; at: Date; status: string };
	let autosave = $state<Autosave>({ state: 'idle' });
	let liveStatus = $derived(autosave.state === 'saved' ? autosave.status : data.doc?.status);
	$effect(() => {
		// a page load or an explicit save starts over
		data.doc;
		autosave = { state: 'idle' };
	});
	let timeFormat = $derived(new Intl.DateTimeFormat(getLocale(), { timeStyle: 'short' }));

	async function autosaveNow(doc: Record<string, unknown>) {
		if (!data.doc || document.querySelector('[data-json]:invalid')) return;
		autosave = { state: 'saving' };
		try {
			const res = await fetch(`${page.url.pathname.replace(/\/$/, '')}/autosave`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ doc }),
			});
			const body = await res.json();
			autosave = body.ok ? { state: 'saved', at: new Date(body.updatedAt), status: body.status } : { state: res.status === 400 ? 'invalid' : 'failed' };
		} catch {
			autosave = { state: 'failed' };
		}
	}
</script>

<template lang="braceml">
	svelte:head > title '{heading} · {m.app_name()}'

	if !collection.single {
		a(
			href={localizeHref(resolve('/[collection]', { collection: collection.slug }))}
			class="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		) {
			ArrowLeftIcon class="size-4 rtl:rotate-180"
			'{m.back_to_list({ name: collectionLabel(collection) })}'
		}
	}
	div class="flex flex-wrap items-center gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{heading}'
		if data.doc {
			StatusBadge status={liveStatus}
			Button variant=ghost size=sm class="ms-auto" onclick={() => (showHistory = true)} {
				HistoryIcon class="size-4"
				'{m.history()}'
			}
		}
	}

	if data.doc {
		HistoryPanel bind:open={showHistory} collection={collection} current={data.doc}
	}

	form(
		method=POST
		action="?/save"
		class="mt-6 grid max-w-3xl gap-6"
		novalidate
		use:enhance={({ formElement, submitter, cancel }) => {
			const unpublishing = submitter?.getAttribute('formaction') === '?/unpublish';
			const broken = formElement.querySelector<HTMLElement>('[data-json]:invalid');
			if (broken && !unpublishing) {
				cancel();
				broken.focus();
				toast.error(m.fix_errors());
				return;
			}
			saving = true;
			return async ({ result, update }) => {
				saving = false;
				// keep what the user typed when the save fails
				await update({ reset: false });
				if (result.type === 'success') {
					const data = result.data ?? {};
					toast.success(data.unpublished ? m.unpublished() : data.published ? m.status_published() : m.saved());
				} else if (result.type === 'failure') toast.error(m.fix_errors());
			};
		}}
	) {
		if issues[''] {
			p role=alert class="text-sm text-destructive" '{issues[""].join(" ")}'
		}

		key values {
			EntryFields collection={collection} initial={values} issues={issues} relationOptions={data.relationOptions} onpause={data.doc ? autosaveNow : undefined}
		}

		div class="flex flex-wrap gap-2" {
			Button type=submit variant=outline disabled={saving} '{saving ? m.saving() : m.save_draft()}'
			Button type=submit formaction="?/publish" disabled={saving} '{m.publish()}'
			span class="self-center text-sm text-muted-foreground data-[bad=true]:text-destructive" aria-live=polite data-bad={autosave.state === 'invalid' || autosave.state === 'failed'} {
				if autosave.state === 'saving' {
					'{m.autosaving()}'
				} else if autosave.state === 'saved' {
					'{m.autosaved({ time: timeFormat.format(autosave.at) })}'
				} else if autosave.state === 'invalid' {
					'{m.autosave_invalid()}'
				} else if autosave.state === 'failed' {
					'{m.autosave_failed()}'
				}
			}
			if data.doc && liveStatus !== 'draft' {
				Button type=submit formaction="?/unpublish" formnovalidate variant=ghost class="ms-auto" disabled={saving} '{m.unpublish()}'
			}
		}
	}
</template>
