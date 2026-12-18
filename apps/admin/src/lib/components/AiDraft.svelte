<script lang="ts">
	import { fieldLabel, type Field } from '@brace-cms/schema';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { askAi, isEmptyValue, maxDraftPrompt } from '#lib/ai.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '#lib/components/ui/sheet/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * "Draft with AI" for a new entry: the editor describes what they want, and the answer goes into the fields
	 * that are still empty, as typing would. What the editor wrote is kept; nothing is saved. Closing the panel
	 * while it waits cancels the request.
	 */
	let {
		fields,
		url,
		locale = '',
		snapshot,
		read,
		write,
	}: {
		/** The fields a draft may fill: the form's top-level fields of a kind the API takes. */
		fields: Field[];
		/** The route that asks the API for the draft. */
		url: string;
		/** The language being edited, for a collection with localized fields. */
		locale?: string;
		/** The form's values, as the editor has them. */
		snapshot: () => Record<string, unknown>;
		read: (field: Field) => unknown;
		write: (field: Field, value: unknown) => void;
	} = $props();

	const id = $props.id();
	let open = $state(false);
	// the button that opened the panel, which gets the focus back when it closes
	let opener = $state<HTMLElement | null>(null);
	let prompt = $state('');
	let busy = $state(false);
	let problem = $state('');
	let controller: AbortController | null = null;
	type Done = { filled: string[]; dropped: string[]; undo: () => void; undone: boolean };
	let done = $state<Done | null>(null);

	async function generate() {
		if (busy || !prompt.trim()) return;
		busy = true;
		problem = '';
		done = null;
		controller = new AbortController();
		const answer = await askAi<{ values: Record<string, unknown>; dropped: string[] }>(
			url,
			{ prompt: prompt.trim(), doc: snapshot(), ...(locale ? { locale } : {}) },
			'draft',
			controller.signal,
		);
		busy = false;
		if (!answer.ok) {
			problem = answer.message;
			return;
		}
		// only the fields asked for, and only the ones still empty: the editor may have typed while it waited
		const before: [Field, unknown][] = [];
		for (const field of fields) {
			if (!Object.hasOwn(answer.data.values, field.name) || !isEmptyValue(read(field))) continue;
			before.push([field, read(field)]);
			write(field, answer.data.values[field.name]);
		}
		const label = (name: string) => {
			const field = fields.find((f) => f.name === name);
			return field ? fieldLabel(field) : name;
		};
		done = {
			filled: before.map(([field]) => fieldLabel(field)),
			dropped: answer.data.dropped.map(label),
			undone: false,
			undo: () => {
				for (const [field, value] of before) write(field, value);
				if (done) done.undone = true;
			},
		};
	}
</script>

<template lang="braceml">
	div > Button bind:ref={opener} type=button variant=outline size=sm onclick={() => (open = true)} {
		SparklesIcon class="size-4"
		'{m.ai_draft_open()}'
	}

	Sheet(
		bind:open
		onOpenChange={(isOpen) => {
			// a request that is still waiting is no longer wanted: its answer would change the form unseen
			if (!isOpen) controller?.abort();
		}}
	) {
		SheetContent class="overflow-y-auto data-[side=end]:w-full data-[side=end]:sm:max-w-lg" onCloseAutoFocus={(e) => { e.preventDefault(); opener?.focus(); }} {
			SheetHeader {
				SheetTitle '{m.ai_draft_title()}'
				SheetDescription '{m.ai_draft_intro()}'
			}
			form class="grid gap-4 px-4 pb-6" novalidate onsubmit={(e) => { e.preventDefault(); generate(); }} {
				div class="grid gap-2" {
					Label for="{id}-prompt" '{m.ai_draft_prompt()}'
					Textarea id="{id}-prompt" bind:value={prompt} rows={6} maxlength={maxDraftPrompt} aria-describedby="{id}-count"
					p id="{id}-count" class="text-xs text-muted-foreground" '{m.ai_draft_count({ count: prompt.length, max: maxDraftPrompt })}'
				}
				div > Button type=submit disabled={busy || !prompt.trim()} {
					SparklesIcon class="size-4"
					'{busy ? m.ai_draft_generating() : m.ai_draft_generate()}'
				}
				if problem {
					p role=alert class="text-sm text-destructive" '{problem}'
				}
				div role=status class="grid gap-2 text-sm" {
					if done {
						if done.filled.length {
							p '{m.ai_draft_filled({ fields: done.filled.join(", ") })}'
						} else {
							p '{m.ai_draft_nothing()}'
						}
						if done.dropped.length {
							p class="text-muted-foreground" '{m.ai_draft_dropped({ fields: done.dropped.join(", ") })}'
						}
						if done.filled.length {
							p class="text-muted-foreground" '{m.ai_draft_review()}'
							div class="flex gap-2" {
								Button type=button variant=outline size=sm disabled={done.undone} onclick={() => done?.undo()} '{done.undone ? m.ai_undone() : m.ai_undo()}'
							}
						}
					}
				}
			}
		}
	}
</template>
