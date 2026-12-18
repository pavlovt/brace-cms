<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { fieldLabel, type Field } from '@brace-cms/schema';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { entryAi, type EntryAi } from '#lib/ai.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * "Suggest with AI" for the SEO group: asks for a title and description from the form as it is now and
	 * puts them in the group, as typing would. Nothing is saved, so the page treats them like typed text: they
	 * are autosaved, and leaving with them asks first. Undo puts the earlier texts back.
	 */
	let { group, fields }: { group: Record<string, unknown>; fields: Field[] } = $props();

	const ai = getContext<EntryAi | undefined>(entryAi);
	// only the fields the answer has, and the group's own
	const names = ['title', 'description'];
	let busy = $state(false);
	// the form is made again by a save: an answer that comes after it has no group to go in
	let gone = false;
	onDestroy(() => (gone = true));

	async function suggest() {
		if (!ai?.seo || busy) return;
		busy = true;
		try {
			const answer = await ai.seo();
			if (gone) return;
			if (!answer.ok) {
				if (answer.message) toast.error(answer.message);
				return;
			}
			const before: Record<string, unknown> = {};
			const changed: string[] = [];
			for (const field of fields) {
				const next = names.includes(field.name) ? answer.data.values[field.name] : undefined;
				if (typeof next !== 'string' || !next) continue;
				before[field.name] = group[field.name];
				group[field.name] = next;
				changed.push(fieldLabel(field));
			}
			if (!changed.length) {
				toast.info(m.ai_seo_nothing());
				return;
			}
			toast.success(m.ai_seo_done({ fields: changed.join(', ') }), {
				duration: 12_000,
				action: {
					label: m.ai_undo(),
					onClick: () => {
						for (const [name, value] of Object.entries(before)) group[name] = value;
					},
				},
			});
		} finally {
			busy = false;
		}
	}
</script>

<template lang="braceml">
	div > Button type=button variant=outline size=sm disabled={busy} onclick={suggest} {
		SparklesIcon class="size-4"
		'{busy ? m.ai_suggesting() : m.ai_suggest_seo()}'
	}
</template>
