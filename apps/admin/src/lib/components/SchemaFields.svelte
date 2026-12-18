<script lang="ts">
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import SchemaFields from './SchemaFields.svelte';
	import { changeType, fieldTypes, type FieldDraft } from '#lib/builder.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { m } from '#lib/paraglide/messages.js';

	/** The fields of a collection, group, array or block type, as the builder edits them. */
	let {
		fields = $bindable(),
		collections,
		localization,
		top = false,
		locked = [],
	}: {
		fields: FieldDraft[];
		/** What a relation can point to. */
		collections: string[];
		localization: boolean;
		top?: boolean;
		/** Fields with code in cms.config.ts, which can't be renamed or removed. */
		locked?: string[];
	} = $props();

	const select = 'h-9 w-full rounded-md border bg-background px-3 text-sm';
	const caption = 'grid gap-1 text-sm';
	const check = 'flex items-center gap-2';
	const uniqueTypes = ['text', 'number', 'date', 'datetime', 'slug', 'email', 'url', 'color', 'select', 'relation'];

	/** Fields added in this session start open, and stay open while they are named. */
	const fresh = new WeakSet<FieldDraft>();
	function addField() {
		fields = [...fields, { name: '', type: 'text' }];
		fresh.add(fields[fields.length - 1]);
	}
	function move(at: number, by: number) {
		const next = [...fields];
		[next[at], next[at + by]] = [next[at + by], next[at]];
		fields = next;
	}
	/** An empty box removes the setting. */
	function set(target: Record<string, unknown>, key: string, value: unknown) {
		if (value === '' || value === false || value === undefined) delete target[key];
		else target[key] = value;
	}
	// a slug field is unique unless it says it isn't
	function setUnique(field: FieldDraft, on: boolean) {
		if (field.type !== 'slug') set(field, 'unique', on);
		else if (on) delete field.unique;
		else field.unique = false;
	}
	const number = (value: string) => (value.trim() === '' || Number.isNaN(Number(value)) ? undefined : Number(value));
	const options = (field: FieldDraft) =>
		((field.options as { value: string; label?: string }[] | undefined) ?? []).map((o) => (o.label ? `${o.value} | ${o.label}` : o.value)).join('\n');
	const parseOptions = (value: string) =>
		value
			.split('\n')
			.map((line) => line.split('|').map((part) => part.trim()))
			.filter(([first]) => first)
			.map(([first, label]) => (label ? { value: first, label } : { value: first }));
	const list = (value: string) => {
		const items = value.split(',').map((item) => item.trim()).filter(Boolean);
		return items.length ? items : undefined;
	};
</script>

<template lang="braceml">
	div class="grid gap-2" {
		each fields as field, at (field) {
			@const fixed = locked.includes(field.name)
			div class="relative rounded-md border" {
				details open={fresh.has(field)} {
					summary class="flex min-h-11 cursor-pointer items-center gap-2 px-3 py-1 pe-32" {
						span class="font-mono text-sm" dir=ltr '{field.name || "…"}'
						span class="text-xs text-muted-foreground" '{field.type}'
					}
					div class="grid gap-3 border-t p-3" {
						if fixed {
							p class="text-xs text-muted-foreground" '{m.builder_has_code()}'
						}
						div class="grid gap-3 sm:grid-cols-3" {
							label class={caption} {
								'{m.builder_name()}'
								Input dir=ltr value={field.name} disabled={fixed} oninput={(e) => (field.name = e.currentTarget.value)}
							}
							label class={caption} {
								'{m.builder_label()}'
								Input value={field.label ?? ''} oninput={(e) => set(field, 'label', e.currentTarget.value)}
							}
							label class={caption} {
								'{m.builder_type()}'
								select class={select} value={field.type} onchange={(e) => changeType(field, e.currentTarget.value as FieldDraft['type'])} {
									each fieldTypes.filter((t) => top || t !== 'slug') as type (type) {
										option value={type} '{type}'
									}
								}
							}
						}
						div class="flex flex-wrap gap-x-6 gap-y-2 text-sm" {
							label class={check} {
								input type=checkbox checked={!!field.required} onchange={(e) => set(field, 'required', e.currentTarget.checked)}
								'{m.builder_required()}'
							}
							if top && uniqueTypes.includes(field.type) {
								label class={check} {
									input type=checkbox checked={field.unique === true || (field.type === 'slug' && field.unique !== false)} onchange={(e) => setUnique(field, e.currentTarget.checked)}
									'{m.builder_unique()}'
								}
							}
							// a price per language is not supported
							if top && localization && field.type !== 'money' {
								label class={check} {
									input type=checkbox checked={!!field.localized} onchange={(e) => set(field, 'localized', e.currentTarget.checked)}
									'{m.builder_localized()}'
								}
							}
							if field.type === 'relation' || field.type === 'upload' {
								label class={check} {
									input type=checkbox checked={!!field.many} onchange={(e) => set(field, 'many', e.currentTarget.checked)}
									'{m.builder_many()}'
								}
							}
						}
						div class="grid gap-3 sm:grid-cols-2" {
							if field.type === 'text' || field.type === 'tags' {
								label class={caption} {
									'{m.builder_max_length()}'
									Input type=number value={(field.maxLength as number) ?? ''} oninput={(e) => set(field, 'maxLength', number(e.currentTarget.value))}
								}
							}
							if field.type === 'tags' {
								label class={caption} {
									'{m.builder_max_tags()}'
									Input type=number value={(field.maxTags as number) ?? ''} oninput={(e) => set(field, 'maxTags', number(e.currentTarget.value))}
								}
							}
							if field.type === 'number' {
								label class={caption} {
									'{m.builder_min()}'
									Input type=number value={(field.min as number) ?? ''} oninput={(e) => set(field, 'min', number(e.currentTarget.value))}
								}
								label class={caption} {
									'{m.builder_max()}'
									Input type=number value={(field.max as number) ?? ''} oninput={(e) => set(field, 'max', number(e.currentTarget.value))}
								}
							}
							if field.type === 'money' {
								label class={caption} {
									'{m.builder_currency()}'
									Input dir=ltr placeholder="EUR" maxlength=3 value={(field.currency as string) ?? ''} oninput={(e) => set(field, 'currency', e.currentTarget.value.toUpperCase())}
								}
								label class={caption} {
									'{m.builder_min_money()}'
									Input type=number step=1 value={(field.min as number) ?? ''} oninput={(e) => set(field, 'min', number(e.currentTarget.value))}
								}
								label class={caption} {
									'{m.builder_max_money()}'
									Input type=number step=1 value={(field.max as number) ?? ''} oninput={(e) => set(field, 'max', number(e.currentTarget.value))}
								}
							}
							if field.type === 'relation' {
								label class={caption} {
									'{m.builder_to()}'
									select class={select} value={(field.to as string) ?? ''} disabled={!!field.treeParent} onchange={(e) => (field.to = e.currentTarget.value)} {
										option value="" '{m.select_placeholder()}'
										each collections as slug (slug) {
											option value={slug} '{slug}'
										}
									}
								}
							}
							if field.type === 'upload' {
								label class={caption} {
									'{m.builder_mime_types()}'
									Input dir=ltr placeholder="image/*" value={((field.mimeTypes as string[] | undefined) ?? []).join(', ')} onchange={(e) => set(field, 'mimeTypes', list(e.currentTarget.value))}
								}
							}
							if field.type === 'slug' {
								label class={caption} {
									'{m.builder_from()}'
									select class={select} value={(field.from as string) ?? ''} onchange={(e) => set(field, 'from', e.currentTarget.value)} {
										option value="" '{m.builder_use_as_title()}'
										each fields.filter((f) => f !== field) as other (other) {
											option value={other.name} '{other.name}'
										}
									}
								}
							}
							if field.type === 'array' || field.type === 'blocks' {
								label class={caption} {
									'{m.builder_min_rows()}'
									Input type=number value={(field.minRows as number) ?? ''} oninput={(e) => set(field, 'minRows', number(e.currentTarget.value))}
								}
								label class={caption} {
									'{m.builder_max_rows()}'
									Input type=number value={(field.maxRows as number) ?? ''} oninput={(e) => set(field, 'maxRows', number(e.currentTarget.value))}
								}
							}
						}
						if field.type === 'select' {
							label class={caption} {
								'{m.builder_options()}'
								textarea class="min-h-24 rounded-md border bg-background p-2 font-mono text-sm" dir=ltr value={options(field)} onchange={(e) => (field.options = parseOptions(e.currentTarget.value))}
							}
						}
						if (field.type === 'group' || field.type === 'array') && field.fields {
							div class="border-s-2 ps-3" {
								SchemaFields bind:fields={field.fields} collections={collections} localization={localization}
							}
						}
						if field.type === 'blocks' && field.blocks {
							p class="text-sm font-medium" '{m.builder_block_types()}'
							each field.blocks as block (block) {
								div class="grid gap-3 rounded-md border p-3" {
									div class="flex flex-wrap items-end gap-3" {
										label class={caption} {
											'{m.builder_slug()}'
											Input dir=ltr value={block.slug} oninput={(e) => (block.slug = e.currentTarget.value)}
										}
										label class={caption} {
											'{m.builder_label()}'
											Input value={block.label ?? ''} oninput={(e) => set(block, 'label', e.currentTarget.value)}
										}
										Button type=button variant=ghost size=icon class="ms-auto" aria-label="{m.builder_remove()}: {block.slug}" onclick={() => (field.blocks = field.blocks!.filter((b) => b !== block))} {
											Trash2Icon class="size-4"
										}
									}
									SchemaFields bind:fields={block.fields} collections={collections} localization={localization}
								}
							}
							div {
								Button type=button variant=outline size=sm onclick={() => field.blocks!.push({ slug: '', fields: [] })} {
									PlusIcon class="size-4"
									'{m.builder_add_block()}'
								}
							}
						}
					}
				}
				// beside the summary, not in it: a button in a summary is a control inside a control
				div class="absolute end-3 top-1 flex" {
					Button type=button variant=ghost size=icon disabled={at === 0} aria-label="{m.builder_move_up()}: {field.name}" onclick={() => move(at, -1)} {
						ArrowUpIcon class="size-4"
					}
					Button type=button variant=ghost size=icon disabled={at === fields.length - 1} aria-label="{m.builder_move_down()}: {field.name}" onclick={() => move(at, 1)} {
						ArrowDownIcon class="size-4"
					}
					Button type=button variant=ghost size=icon disabled={fixed || !!field.treeParent} aria-label="{m.builder_remove()}: {field.name}" onclick={() => (fields = fields.filter((f) => f !== field))} {
						Trash2Icon class="size-4"
					}
				}
			}
		}
		div {
			Button type=button variant=outline size=sm onclick={addField} {
				PlusIcon class="size-4"
				'{m.builder_add_field()}'
			}
		}
	}
</template>
