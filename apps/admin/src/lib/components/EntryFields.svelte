<script lang="ts">
	import { conditionMet, slugify, slugSource, type Collection } from '@brace-cms/schema';
	import FieldInput from '#lib/components/FieldInput.svelte';
	import { blankValue } from '#lib/fields.js';

	type Option = { value: string; label: string };

	/**
	 * The fields of an entry, edited as one object and submitted as JSON in the `doc` form
	 * field. The page remounts this component when the stored values change.
	 */
	let {
		collection,
		initial,
		issues,
		relationOptions,
		onpause,
		onchange,
		fields = {},
	}: {
		collection: Collection;
		initial: Record<string, unknown>;
		issues: Record<string, string[]>;
		/** Entries to pick from, by collection slug. */
		relationOptions: Record<string, Option[]>;
		/** Called with the entry two seconds after it last changed. */
		onpause?: (doc: Record<string, unknown>) => void;
		/** Called with the entry on every change, for live preview. */
		onchange?: (doc: Record<string, unknown>) => void;
		/** What the caller may do per field; a field it can't read is hidden, one it can't change is disabled. */
		fields?: Record<string, { read: boolean; update: boolean }>;
	} = $props();

	const start = () => Object.fromEntries(collection.fields.map((f) => [f.name, blankValue(f, structuredClone(initial[f.name]))]));
	let doc = $state<Record<string, unknown>>(start());

	$effect(() => {
		const now = $state.snapshot(doc);
		onchange?.(now);
	});

	// the entry as last reported, so only real changes are reported
	let reported = JSON.stringify(doc);
	$effect(() => {
		const now = JSON.stringify(doc);
		if (!onpause || now === reported) return;
		const timer = setTimeout(() => {
			reported = now;
			onpause(JSON.parse(now));
		}, 2000);
		return () => clearTimeout(timer);
	});

	/** What an empty slug becomes on save, shown as its placeholder. */
	function slugPlaceholder(name: string) {
		const field = collection.fields.find((f) => f.name === name);
		if (field?.type !== 'slug') return undefined;
		const source = doc[slugSource(collection, field) ?? ''];
		return typeof source === 'string' ? slugify(source) || undefined : undefined;
	}
</script>

<template lang="braceml">
	input type=hidden name=doc value={JSON.stringify(doc)}

	snippet input(field: Collection['fields'][number]) {
		FieldInput(
			field={field}
			bind:value={doc[field.name]}
			path={field.name}
			issues={issues}
			relationOptions={relationOptions}
			placeholder={slugPlaceholder(field.name)}
		)
	}

	each collection.fields as field (field.name) {
		if conditionMet(field.condition, doc) && fields[field.name]?.read !== false {
			if fields[field.name]?.update === false {
				fieldset disabled class="contents" {
					@render input(field)
				}
			} else {
				@render input(field)
			}
		}
	}
</template>
