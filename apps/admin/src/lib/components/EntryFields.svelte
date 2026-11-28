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
	}: {
		collection: Collection;
		initial: Record<string, unknown>;
		issues: Record<string, string[]>;
		/** Entries to pick from, by collection slug. */
		relationOptions: Record<string, Option[]>;
	} = $props();

	const start = () => Object.fromEntries(collection.fields.map((f) => [f.name, blankValue(f, structuredClone(initial[f.name]))]));
	let doc = $state<Record<string, unknown>>(start());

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

	each collection.fields as field (field.name) {
		if conditionMet(field.condition, doc) {
			FieldInput(
				field={field}
				bind:value={doc[field.name]}
				path={field.name}
				issues={issues}
				relationOptions={relationOptions}
				placeholder={slugPlaceholder(field.name)}
			)
		}
	}
</template>
