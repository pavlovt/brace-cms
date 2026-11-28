<script lang="ts">
	import { fieldLabel, type Field } from '@brace-cms/schema';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select, SelectTrigger, SelectContent, SelectItem } from '#lib/components/ui/select/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { m } from '#lib/paraglide/messages.js';

	type Option = { value: string; label: string };

	let {
		field,
		value = $bindable(),
		errors = [],
		relationOptions = [],
		placeholder,
	}: {
		field: Field;
		value: unknown;
		errors?: string[];
		relationOptions?: Option[];
		placeholder?: string;
	} = $props();

	const id = $props.id();
	let inputId = $derived(`${id}-${field.name}`);
	let errorId = $derived(`${inputId}-error`);
	let invalid = $derived(errors.length > 0);

	let options = $derived<Option[]>(
		field.type === 'select'
			? field.options.map((o) => ({ value: o.value, label: o.label ?? o.value }))
			: relationOptions,
	);
	const optionLabel = (v: string) => options.find((o) => o.value === v)?.label ?? v;

	const inputTypes: Partial<Record<Field['type'], string>> = {
		number: 'number',
		date: 'date',
		email: 'email',
		url: 'url',
	};

	// json: the text being edited, which may not parse yet
	const initialValue = () => value;
	let jsonText = $state(initialValue() == null ? '' : JSON.stringify(initialValue(), null, 2));
	let jsonError = $state(false);

	function onJsonInput(e: Event & { currentTarget: HTMLTextAreaElement }) {
		jsonText = e.currentTarget.value;
		try {
			value = jsonText.trim() === '' ? null : JSON.parse(jsonText);
			jsonError = false;
		} catch {
			jsonError = true;
		}
		// the page refuses to submit while a JSON field is :invalid
		e.currentTarget.setCustomValidity(jsonError ? m.json_invalid() : '');
	}

	// datetime: shown in the browser's time zone, stored in UTC. Set on the client only,
	// since the server doesn't know the viewer's time zone.
	let localTime = $state('');
	$effect(() => {
		if (field.type !== 'datetime' || typeof value !== 'string') return;
		const date = new Date(value);
		localTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
	});
	const onTimeInput = (e: Event & { currentTarget: HTMLInputElement }) => {
		value = e.currentTarget.value ? new Date(e.currentTarget.value).toISOString() : null;
	};
</script>

<template lang="braceml">
	div class="grid gap-2" {
		if field.type === 'boolean' {
			div class="flex items-center gap-2" {
				Checkbox id={inputId} checked={value === true} onCheckedChange={(checked) => (value = checked)} aria-invalid={invalid || undefined}
				Label for={inputId} '{fieldLabel(field)}'
			}
		} else {
			Label for={inputId} {
				'{fieldLabel(field)}'
				if field.required {
					span class="text-destructive" aria-hidden=true '*'
				}
			}

			if field.type === 'textarea' {
				Textarea(
					id={inputId}
					bind:value
					rows={6}
					required={field.required}
					aria-invalid={invalid || undefined}
					aria-describedby={invalid ? errorId : undefined}
				)
			} else if field.type === 'json' {
				Textarea(
					id={inputId}
					value={jsonText}
					oninput={onJsonInput}
					rows={8}
					spellcheck=false
					dir=ltr
					data-json
					class="font-mono text-xs"
					aria-invalid={invalid || jsonError || undefined}
					aria-describedby={invalid || jsonError ? errorId : undefined}
				)
			} else if field.type === 'select' || (field.type === 'relation' && !field.many) {
				Select type=single bind:value={() => (value as string | null) ?? '', (v) => (value = v || null)} {
					SelectTrigger id={inputId} class="w-full sm:w-72" aria-invalid={invalid || undefined} {
						if value {
							'{optionLabel(value as string)}'
						} else {
							span class="text-muted-foreground" '{m.select_placeholder()}'
						}
					}
					SelectContent {
						if !field.required {
							SelectItem value="" label={m.none()} '{m.none()}'
						}
						each options as option (option.value) {
							SelectItem value={option.value} label={option.label} '{option.label}'
						}
					}
				}
			} else if field.type === 'relation' {
				Select type=multiple bind:value={() => (value as string[] | null) ?? [], (v) => (value = v)} {
					SelectTrigger id={inputId} class="w-full sm:w-72" aria-invalid={invalid || undefined} {
						if Array.isArray(value) && value.length {
							'{value.map(optionLabel).join(", ")}'
						} else {
							span class="text-muted-foreground" '{m.select_placeholder()}'
						}
					}
					SelectContent {
						each options as option (option.value) {
							SelectItem value={option.value} label={option.label} '{option.label}'
						}
					}
				}
			} else if field.type === 'datetime' {
				Input id={inputId} type=datetime-local value={localTime} oninput={onTimeInput} class="sm:max-w-xs" aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
			} else if field.type === 'color' {
				div class="flex items-center gap-2" {
					Input id={inputId} type=color bind:value={() => (value as string | null) ?? '#000000', (v) => (value = v)} class="h-9 w-14 p-1" aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
					span class="font-mono text-sm text-muted-foreground" dir=ltr '{value ?? m.none()}'
					if value != null && !field.required {
						Button type=button variant=ghost size=icon onclick={() => (value = null)} aria-label={m.clear()} {
							XIcon class="size-4"
						}
					}
				}
			} else {
				Input(
					id={inputId}
					bind:value
					type={inputTypes[field.type] ?? 'text'}
					step={field.type === 'number' ? 'any' : undefined}
					min={field.type === 'number' ? field.min : undefined}
					max={field.type === 'number' ? field.max : undefined}
					maxlength={field.type === 'text' ? field.maxLength : undefined}
					placeholder={placeholder}
					dir={field.type === 'slug' || field.type === 'url' || field.type === 'email' ? 'ltr' : undefined}
					required={field.required}
					class="sm:max-w-md"
					aria-invalid={invalid || undefined}
					aria-describedby={invalid ? errorId : undefined}
				)
			}
		}

		if jsonError {
			p id={errorId} class="text-sm text-destructive" '{m.json_invalid()}'
		} else if invalid {
			p id={errorId} class="text-sm text-destructive" '{errors.join(" ")}'
		}
	}
</template>
