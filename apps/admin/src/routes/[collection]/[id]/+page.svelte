<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import { collectionLabel } from '@brace-cms/schema';
	import FieldInput from '#lib/components/FieldInput.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { entryTitle } from '#lib/fields.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let collection = $derived(data.collection);
	// after a failed save, show what was sent rather than the stored entry
	let values = $derived<Record<string, unknown>>(form?.values ?? data.doc ?? {});
	let issues = $derived<Record<string, string[]>>(form?.issues ?? {});
	let heading = $derived(
		data.doc
			? m.edit_entry({ name: entryTitle(collection, data.doc, m.untitled()) })
			: m.new_entry({ name: collectionLabel(collection, false) }),
	);
	let saving = $state(false);
</script>

<template lang="braceml">
	svelte:head > title '{heading} · {m.app_name()}'

	a(
		href={localizeHref(resolve('/[collection]', { collection: collection.slug }))}
		class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	) {
		ArrowLeftIcon class="size-4 rtl:rotate-180"
		'{m.back_to_list({ name: collectionLabel(collection) })}'
	}
	h1 class="mt-2 text-2xl font-semibold tracking-tight" '{heading}'

	form(
		method=POST
		action="?/save"
		class="mt-6 grid max-w-3xl gap-6"
		novalidate
		use:enhance={() => {
			saving = true;
			return async ({ result, update }) => {
				saving = false;
				// keep what the user typed when the save fails
				await update({ reset: false });
				if (result.type === 'success') toast.success(m.saved());
				else if (result.type === 'failure') toast.error(m.fix_errors());
			};
		}}
	) {
		if issues[''] {
			p role=alert class="text-sm text-destructive" '{issues[""].join(" ")}'
		}

		key values {
			each collection.fields as field (field.name) {
				FieldInput field={field} value={values[field.name]} errors={issues[field.name]} relationOptions={data.relationOptions[field.name]}
			}
		}

		div class="flex gap-2" {
			Button type=submit disabled={saving} '{saving ? m.saving() : m.save()}'
		}
	}
</template>
