<script lang="ts">
	import { fieldLabel, type Field } from '@brace-cms/schema';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select, SelectTrigger, SelectContent, SelectItem } from '#lib/components/ui/select/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { m } from '#lib/paraglide/messages.js';

	type Option = { value: string; label: string };

	let {
		field,
		value,
		errors = [],
		relationOptions = [],
	}: { field: Field; value: unknown; errors?: string[]; relationOptions?: Option[] } = $props();

	const id = $props.id();
	let inputId = $derived(`${id}-${field.name}`);
	let errorId = $derived(`${inputId}-error`);
	let invalid = $derived(errors.length > 0);
	let text = $derived(value == null ? '' : String(value));

	let options = $derived<Option[]>(
		field.type === 'select'
			? field.options.map((o) => ({ value: o.value, label: o.label ?? o.value }))
			: relationOptions,
	);

	// the parent remounts this component when the values change, so reading the prop once is enough
	const initial = () => value;
	let single = $state(initial() == null ? '' : String(initial()));
	let many = $state(Array.isArray(initial()) ? (initial() as string[]) : []);
	let checked = $state(initial() === true);

	const optionLabel = (v: string) => options.find((o) => o.value === v)?.label ?? v;
</script>

<template lang="braceml">
	div class="grid gap-2" {
		if field.type === 'boolean' {
			div class="flex items-center gap-2" {
				Checkbox id={inputId} name={field.name} bind:checked aria-invalid={invalid || undefined}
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
					name={field.name}
					value={text}
					rows={6}
					required={field.required}
					aria-invalid={invalid || undefined}
					aria-describedby={invalid ? errorId : undefined}
				)
			} else if field.type === 'select' || (field.type === 'relation' && !field.many) {
				Select type=single name={field.name} bind:value={single} {
					SelectTrigger id={inputId} class="w-full sm:w-72" aria-invalid={invalid || undefined} {
						if single {
							'{optionLabel(single)}'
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
				Select type=multiple name={field.name} bind:value={many} {
					SelectTrigger id={inputId} class="w-full sm:w-72" aria-invalid={invalid || undefined} {
						if many.length {
							'{many.map(optionLabel).join(", ")}'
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
			} else {
				Input(
					id={inputId}
					name={field.name}
					value={text}
					type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
					step={field.type === 'number' ? 'any' : undefined}
					min={field.type === 'number' ? field.min : undefined}
					max={field.type === 'number' ? field.max : undefined}
					maxlength={field.type === 'text' ? field.maxLength : undefined}
					required={field.required}
					class="sm:max-w-md"
					aria-invalid={invalid || undefined}
					aria-describedby={invalid ? errorId : undefined}
				)
			}
		}

		if invalid {
			p id={errorId} class="text-sm text-destructive" '{errors.join(" ")}'
		}
	}
</template>
