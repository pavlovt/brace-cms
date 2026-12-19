<script lang="ts">
	import { getContext, untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import type { SvelteMap } from 'svelte/reactivity';
	import { flip } from 'svelte/animate';
	import {
		cleanEmbed,
		conditionMet,
		fieldLabel,
		formatMoney,
		formatMoneyInput,
		isMoney,
		parseMoneyInput,
		rowFields,
		rowId,
		type Field,
	} from '@brace-cms/schema';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import FileIcon from '@lucide/svelte/icons/file';
	import LockIcon from '@lucide/svelte/icons/lock';
	import GripVerticalIcon from '@lucide/svelte/icons/grip-vertical';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import XIcon from '@lucide/svelte/icons/x';
	import AiSeoButton from './AiSeoButton.svelte';
	import FieldInput from './FieldInput.svelte';
	import MediaPicker from './MediaPicker.svelte';
	import RichTextEditor from './RichTextEditor.svelte';
	import { formatSize, isImage, listMedia, uploadFile, variantUrl, type MediaItem } from '#lib/media.js';
	import { entryAi, type EntryAi } from '#lib/ai.js';
	import { blankValue, jsonDrafts } from '#lib/fields.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select, SelectTrigger, SelectContent, SelectItem } from '#lib/components/ui/select/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	type Option = { value: string; label: string };

	/**
	 * One field of an entry, bound to its value. Groups and arrays render their own fields with
	 * this component again. `path` names the value in the API's issues, like `links.0.url`.
	 */
	let {
		field,
		value = $bindable(),
		path,
		draftKey,
		issues = {},
		relationOptions = {},
		placeholder,
		seo = false,
		disabled = false,
	}: {
		field: Field;
		value: unknown;
		path: string;
		/** Names the field's unparsed JSON text; unlike `path` it holds a row's id, not its place in the list. Defaults to `path`. */
		draftKey?: string;
		issues?: Record<string, string[]>;
		/** Entries to pick from, by collection slug. */
		relationOptions?: Record<string, Option[]>;
		placeholder?: string;
		/** A field of `seoFields()`, which gets a length hint. */
		seo?: boolean;
		/** The entry or the field can't be changed; the browser already disables controls, but not an editor. */
		disabled?: boolean;
	} = $props();

	// what the entry's form offers of the AI help, if the user may use it
	const ai = getContext<EntryAi | undefined>(entryAi);

	// what search results usually show
	const seoLengths: Record<string, [number, number]> = { title: [50, 60], description: [120, 160] };
	let seoLength = $derived(seo ? seoLengths[field.name] : undefined);

	const id = $props.id();
	let inputId = $derived(`${id}-${field.name}`);
	let errorId = $derived(`${inputId}-error`);
	let draftId = $derived(draftKey ?? path);
	// a money value is refused at its amount or at its currency
	let errors = $derived(
		field.type === 'money' ? [path, `${path}.amount`, `${path}.currency`].flatMap((p) => issues[p] ?? []) : (issues[path] ?? []),
	);
	let invalid = $derived(errors.length > 0 || moneyError !== '');

	// tags: Enter or a comma adds what is typed, and so does leaving the box, so a save doesn't lose it
	let tags = $derived(field.type === 'tags' && Array.isArray(value) ? (value as string[]) : []);
	let newTag = $state('');
	function addTag() {
		const tag = newTag.trim();
		newTag = '';
		if (tag && !tags.includes(tag)) value = [...tags, tag];
	}
	function removeTag(tag: string) {
		const left = tags.filter((t) => t !== tag);
		value = left.length ? left : null;
	}
	function onTagKey(e: KeyboardEvent) {
		if (e.key !== 'Enter' && e.key !== ',') return;
		// Enter would otherwise save the form
		e.preventDefault();
		addTag();
	}

	// embed: what the API stored for the link, which stays while the link is unchanged
	const storedEmbed = () => cleanEmbed(value);
	let embedded = $state(storedEmbed());
	$effect.pre(() => {
		const next = cleanEmbed(value);
		if (next) embedded = next;
	});
	let embedUrl = $derived(typeof value === 'string' ? value : (cleanEmbed(value)?.url ?? ''));

	let options = $derived<Option[]>(
		field.type === 'select'
			? field.options.map((o) => ({ value: o.value, label: o.label ?? o.value }))
			: field.type === 'relation'
				? (relationOptions[field.to] ?? [])
				: [],
	);

	// groups, arrays and blocks: the parent always passes an object or a list
	let group = $derived(value as Record<string, unknown>);
	let rows = $derived(value as Record<string, unknown>[]);

	/** Adds an array row, or a block of the given type. */
	function addRow(blockType?: string) {
		if (field.type !== 'array' && field.type !== 'blocks') return;
		const row: Record<string, unknown> = { id: rowId() };
		if (blockType) row.blockType = blockType;
		for (const f of rowFields(field, row) ?? []) row[f.name] = blankValue(f, undefined);
		rows.push(row);
	}

	/** Removes an array row, and the JSON texts of the fields in it that do not parse yet. */
	function removeRow(i: number) {
		const prefix = `${draftId}.${rows[i].id}.`;
		for (const draftName of [...(drafts?.keys() ?? [])]) if (draftName.startsWith(prefix)) drafts?.delete(draftName);
		rows.splice(i, 1);
	}

	const blockLabel = (row: Record<string, unknown>) => {
		const block = field.type === 'blocks' ? field.blocks.find((b) => b.slug === row.blockType) : undefined;
		return block?.label ?? String(row.blockType);
	};

	// Dragging: holding the handle makes its row draggable, so text in the row's inputs can
	// still be selected. Each list keeps its own drag, and its events stop at its rows, so a
	// list inside a block doesn't move the blocks.
	let armed = $state<number | null>(null);
	let dragFrom = $state<number | null>(null);
	let dropAt = $state<number | null>(null);
	let listFull = $derived(
		(field.type === 'array' || field.type === 'blocks') && field.maxRows !== undefined && rows.length >= field.maxRows,
	);
	const endDrag = () => {
		armed = dragFrom = dropAt = null;
	};
	// upload: the chosen media ids, and what is known about each for the thumbnails
	let picking = $state(false);
	let known = $state<Record<string, MediaItem>>({});
	const asked = new Set<string>();
	let fileIds = $derived(
		field.type !== 'upload' ? [] : Array.isArray(value) ? (value as string[]) : value ? [value as string] : [],
	);
	$effect(() => {
		// files chosen before the page opened; each id is asked for once, even if it no longer exists
		const missing = fileIds.filter((fileId) => !asked.has(fileId));
		if (!missing.length) return;
		for (const fileId of missing) asked.add(fileId);
		listMedia({ ids: missing.join(','), limit: '100' }).then((result) => {
			for (const item of result.docs) known[item.id] = item;
		});
	});
	function pickFile(item: MediaItem) {
		known[item.id] = item;
		asked.add(item.id);
		if (field.type !== 'upload') return;
		if (!field.many) value = item.id;
		else value = fileIds.includes(item.id) ? fileIds.filter((x) => x !== item.id) : [...fileIds, item.id];
	}
	function removeFile(fileId: string) {
		value = field.type === 'upload' && field.many ? fileIds.filter((x) => x !== fileId) : null;
	}
	// several files of any kind are attachments, listed by name; pictures stay a grid
	let asList = $derived(
		field.type === 'upload' && !!field.many && !field.mimeTypes?.every((type) => type.startsWith('image/')),
	);
	let droppingFiles = $state(false);
	/** Files dropped on the field: each is uploaded to the library and attached, if the field takes it. */
	async function dropFiles(files: File[]) {
		if (field.type !== 'upload' || disabled) return;
		const types = field.mimeTypes;
		for (const file of field.many ? files : files.slice(0, 1)) {
			const note = toast.loading(m.uploading({ name: file.name }));
			try {
				const item = await uploadFile(file, false, '', !!field.private);
				const fits = !types || types.some((p) => (p.endsWith('/*') ? item.mimeType.startsWith(p.slice(0, -1)) : item.mimeType === p));
				// the file is in the library either way; an image waits there for its alt text
				if (!fits) toast.error(m.issue_file_type({ filename: item.filename, types: types!.join(', ') }), { id: note });
				else if (isImage(item) && !item.alt) toast.error(m.missing_alt_pick(), { id: note });
				else {
					toast.success(m.uploaded({ name: item.filename }), { id: note });
					if (!fileIds.includes(item.id)) pickFile(item);
				}
			} catch (e) {
				toast.error(`${file.name}: ${(e as { status?: number }).status === 413 ? m.file_too_large() : (e as Error).message}`, { id: note });
			}
		}
	}

	function moveRow(from: number, to: number) {
		const [row] = rows.splice(from, 1);
		rows.splice(to, 0, row);
	}
	const optionLabel = (v: string) => options.find((o) => o.value === v)?.label ?? v;

	const inputTypes: Partial<Record<Field['type'], string>> = {
		number: 'number',
		date: 'date',
		email: 'email',
		url: 'url',
	};

	// json: the text being edited, which may not parse yet
	const initialValue = () => value;
	// the page keeps a text that doesn't parse, since switching language mounts the fields again, and
	// since a field in another language is not in the page to be asked whether it is valid
	const drafts = getContext<SvelteMap<string, string> | undefined>(jsonDrafts);
	const draft = untrack(() => drafts?.get(draftId));
	let jsonText = $state(draft ?? (initialValue() == null ? '' : JSON.stringify(initialValue(), null, 2)));
	let jsonError = $state(untrack(() => field.type === 'json') && draft !== undefined);
	$effect(() => {
		// a mounted-again textarea starts valid, and must stop the save as before
		if (jsonError) (document.getElementById(inputId) as HTMLTextAreaElement | null)?.setCustomValidity(m.json_invalid());
	});

	function onJsonInput(e: Event & { currentTarget: HTMLTextAreaElement }) {
		jsonText = e.currentTarget.value;
		try {
			value = jsonText.trim() === '' ? null : JSON.parse(jsonText);
			jsonError = false;
			drafts?.delete(draftId);
		} catch {
			jsonError = true;
			drafts?.set(draftId, jsonText);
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

	// money: the amount as typed, which may not be an amount yet, and the currency. The stored value is
	// { amount, currency } in whole units of the currency's smallest unit; the text is parsed with whole-number
	// arithmetic. What can't be stored yet (text that isn't an amount, an amount without a currency) is kept in the
	// page's `drafts` like JSON that doesn't parse: it counts as unsaved, an autosave waits, and the save is stopped.
	const locale = getLocale();
	const fixedCurrency = () => (field.type === 'money' ? field.currency : undefined);
	// where the input starts: what the page kept, or the stored value
	const start = untrack(() => {
		const stored = isMoney(value) ? value : null;
		const picked = fixedCurrency() ?? stored?.currency ?? '';
		return {
			currency: picked,
			text: draft ?? (stored ? formatMoneyInput(stored.amount, stored.currency, locale) : ''),
			bad: field.type === 'money' && draft !== undefined && parseMoneyInput(draft, picked || 'USD', locale) === null,
		};
	});
	let pickedCurrency = $state(start.currency);
	let currency = $derived(fixedCurrency() ?? pickedCurrency);
	let moneyText = $state(start.text);
	let moneyBad = $state(start.bad);
	// the currencies to pick from are listed in the browser only, since the server's list may differ and would not hydrate
	let currencies = $state<{ code: string; name: string }[]>(start.currency ? [{ code: start.currency, name: '' }] : []);
	$effect(() => {
		if (field.type !== 'money' || field.currency) return;
		try {
			const names = new Intl.DisplayNames(locale, { type: 'currency' });
			const own = untrack(() => pickedCurrency);
			const codes = new Set([...Intl.supportedValuesOf('currency'), ...(own ? [own] : [])]);
			currencies = [...codes].sort().map((code) => ({ code, name: names.of(code) ?? '' }));
		} catch {
			// the codes the field already has stay
		}
	});
	/** A limit of the field the amount is outside of, said as money. */
	let moneyRange = $derived.by(() => {
		if (field.type !== 'money' || moneyBad || !isMoney(value)) return '';
		const at = (amount: number) => formatMoney({ amount, currency: value.currency }, locale);
		if (field.min !== undefined && value.amount < field.min) return m.issue_money_min({ amount: at(field.min) });
		if (field.max !== undefined && value.amount > field.max) return m.issue_money_max({ amount: at(field.max) });
		return '';
	});
	// what is wrong with the amount before the server is asked: not an amount, no currency to put it in, or outside the limits
	let moneyError = $derived(
		field.type !== 'money'
			? ''
			: moneyBad
				? m.money_invalid({ example: formatMoneyInput(1250, currency || 'USD', locale) })
				: !currency && moneyText.trim() !== ''
					? m.money_needs_currency()
					: moneyRange,
	);

	function commitMoney() {
		const text = moneyText.trim();
		if (text === '') {
			moneyBad = false;
			drafts?.delete(draftId);
			value = null;
			return;
		}
		const amount = parseMoneyInput(text, currency || 'USD', locale);
		moneyBad = amount === null;
		if (amount === null || !currency) {
			drafts?.set(draftId, moneyText);
			// the last amount that was stored stays until there is a new one
			return;
		}
		drafts?.delete(draftId);
		value = { amount, currency };
	}
	function onMoneyInput(e: Event & { currentTarget: HTMLInputElement }) {
		moneyText = e.currentTarget.value;
		commitMoney();
	}
	function onCurrencyChange(e: Event & { currentTarget: HTMLSelectElement }) {
		pickedCurrency = e.currentTarget.value;
		commitMoney();
	}
</script>

<template lang="braceml">
	snippet subFields(fields: Field[], values: Record<string, unknown>, prefix: string, draftPrefix: string, forSearch = false) {
		each fields as sub (sub.name) {
			if conditionMet(sub.condition, values) {
				FieldInput field={sub} bind:value={values[sub.name]} path="{prefix}.{sub.name}" draftKey="{draftPrefix}.{sub.name}" issues={issues} relationOptions={relationOptions} seo={forSearch} disabled={disabled}
			}
		}
	}

	if field.type === 'group' {
		fieldset class="grid gap-4 rounded-md border p-4" {
			legend class="px-1 text-sm font-medium" '{fieldLabel(field)}'
			@render subFields(field.fields, group, path, draftId, field.seo)
			if field.seo && ai?.seo && !disabled && field.ai !== false {
				AiSeoButton group={group} fields={field.fields}
			}
			if field.seo {
				figure class="grid max-w-md gap-0.5 rounded-md border p-3" {
					figcaption class="mb-1 text-xs text-muted-foreground" '{m.seo_preview()}'
					if group.canonical {
						span class="truncate text-xs text-muted-foreground" dir=ltr '{group.canonical}'
					}
					span class="truncate text-base text-primary" dir=auto '{group.title || m.untitled()}'
					span class="line-clamp-2 text-sm text-muted-foreground" dir=auto '{group.description || m.seo_no_description()}'
					if group.noindex {
						span class="text-xs text-destructive" '{m.seo_hidden()}'
					}
				}
			}
		}
	} else if field.type === 'array' || field.type === 'blocks' {
		fieldset class="grid gap-3" aria-describedby={invalid ? errorId : undefined} {
			legend class="mb-1 text-sm font-medium" {
				'{fieldLabel(field)} '
				if field.required {
					span class="text-destructive" aria-hidden=true '*'
				}
			}
			each rows as row, i (row.id) {
				div(
					class="grid gap-4 rounded-md border bg-background p-4 data-[dragging=true]:opacity-50 data-[drop=true]:ring-2 data-[drop=true]:ring-primary"
					animate:flip={{ duration: 200 }}
					// dragging is for the mouse; the buttons below move a row for everyone else
					role=presentation
					draggable={armed === i && !disabled}
					data-dragging={dragFrom === i}
					data-drop={dropAt === i && dragFrom !== i}
					ondragstart={(e) => {
						e.stopPropagation();
						if (disabled) {
							e.preventDefault();
							return;
						}
						dragFrom = i;
						e.dataTransfer?.setData('text/plain', String(row.id));
						if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
					}}
					ondragover={(e) => {
						if (dragFrom === null) return;
						e.preventDefault();
						e.stopPropagation();
						dropAt = i;
					}}
					ondrop={(e) => {
						if (dragFrom === null) return;
						e.preventDefault();
						e.stopPropagation();
						if (dragFrom !== i) moveRow(dragFrom, i);
						endDrag();
					}}
					ondragend={endDrag}
				) {
					div class="-mb-2 flex items-center gap-1" {
						span(
							class="-ms-2 cursor-grab touch-none p-1 text-muted-foreground active:cursor-grabbing"
							aria-hidden=true
							onpointerdown={() => {
									// a span ignores the fieldset's disabled, so a read-only entry is told here
									if (!disabled) armed = i;
								}}
							onpointerup={() => (armed = null)}
						) {
							GripVerticalIcon class="size-4"
						}
						span class="me-auto text-sm text-muted-foreground" {
							if field.type === 'blocks' {
								'{i + 1}. '
								span class="font-medium text-foreground" '{blockLabel(row)}'
							} else {
								'{m.row_number({ n: i + 1 })}'
							}
						}
						Button type=button variant=ghost size=icon disabled={i === 0} onclick={() => moveRow(i, i - 1)} aria-label={m.move_up()} {
							ArrowUpIcon class="size-4"
						}
						Button type=button variant=ghost size=icon disabled={i === rows.length - 1} onclick={() => moveRow(i, i + 1)} aria-label={m.move_down()} {
							ArrowDownIcon class="size-4"
						}
						Button type=button variant=ghost size=icon onclick={() => removeRow(i)} aria-label={m.remove_row({ n: i + 1 })} {
							Trash2Icon class="size-4"
						}
					}
					@render subFields(rowFields(field, row) ?? [], row, `${path}.${i}`, `${draftId}.${row.id}`)
				}
			}
			div class="flex flex-wrap gap-2" {
				if field.type === 'blocks' {
					each field.blocks as block (block.slug) {
						Button type=button variant=outline size=sm onclick={() => addRow(block.slug)} disabled={listFull} {
							PlusIcon class="size-4"
							'{block.label ?? block.slug}'
						}
					}
				} else {
					Button type=button variant=outline size=sm onclick={() => addRow()} disabled={listFull} {
						PlusIcon class="size-4"
						'{m.add_row()}'
					}
				}
			}
			if invalid {
				p id={errorId} class="text-sm text-destructive" '{errors.join(" ")}'
			}
		}
	} else {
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
						bind:value={() => (value as string | null) ?? '', (v) => (value = v)}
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
				} else if field.type === 'tags' {
					if tags.length {
						ul class="flex flex-wrap gap-1.5" {
							each tags as tag (tag) {
								li class="flex items-center gap-1 rounded-md border bg-muted py-0.5 ps-2 pe-1 text-sm" {
									span dir=auto '{tag}'
									button type=button class="rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label="{m.remove()}: {tag}" onclick={() => removeTag(tag)} {
										XIcon class="size-3"
									}
								}
							}
						}
					}
					Input(
						id={inputId}
						bind:value={newTag}
						list="{inputId}-used"
						dir=auto
						placeholder={m.tags_hint()}
						onkeydown={onTagKey}
						onblur={addTag}
						class="sm:max-w-md"
						aria-invalid={invalid || undefined}
						aria-describedby={invalid ? errorId : undefined}
					)
					datalist id="{inputId}-used" {
						each relationOptions[`tags:${field.name}`] ?? [] as option (option.value) {
							option value={option.value}
						}
					}
				} else if field.type === 'embed' {
					Input(
						id={inputId}
						type=url
						dir=ltr
						bind:value={() => embedUrl, (url) => (value = url === embedded?.url ? embedded : url || null)}
						placeholder="https://"
						class="sm:max-w-md"
						aria-invalid={invalid || undefined}
						aria-describedby={invalid ? errorId : undefined}
					)
					if embedded && embedUrl === embedded.url {
						a href={embedded.url} target=_blank rel="noreferrer" class="flex max-w-md items-center gap-3 rounded-md border p-2 text-sm hover:bg-muted" {
							if embedded.thumbnail {
								img src={embedded.thumbnail} alt="" class="h-14 w-20 rounded object-cover"
							}
							span class="grid" {
								span class="font-medium" dir=auto '{embedded.title}'
								span class="text-xs text-muted-foreground" '{embedded.provider}'
							}
						}
					} else {
						p class="text-xs text-muted-foreground" '{m.embed_hint()}'
					}
				} else if field.type === 'richText' {
					RichTextEditor bind:value id={inputId} label={fieldLabel(field)} invalid={invalid} describedby={invalid ? errorId : undefined} disabled={disabled}
				} else if field.type === 'upload' {
					// files dragged from the desktop land here; the Choose button is the way in for the keyboard. A group
					// without a name of its own: the label names the button
					div(
						role=group
						class="grid gap-2 rounded-md outline-2 outline-offset-4 outline-transparent transition-colors data-[dragging=true]:outline-dashed data-[dragging=true]:outline-primary"
						data-dragging={droppingFiles}
						ondragover={(e) => {
							if (disabled || !e.dataTransfer?.types.includes('Files')) return;
							e.preventDefault();
							droppingFiles = true;
						}}
						ondragleave={() => (droppingFiles = false)}
						ondrop={(e) => {
							const files = [...(e.dataTransfer?.files ?? [])];
							droppingFiles = false;
							if (disabled || !files.length) return;
							e.preventDefault();
							void dropFiles(files);
						}}
					) {
						if fileIds.length && asList {
							ul class="grid gap-1 sm:max-w-md" data-testid=attachments {
								each fileIds as fileId (fileId) {
									@const item = known[fileId]
									li class="flex items-center gap-3 rounded-md border p-2" {
										div class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded bg-muted" {
											if item && isImage(item) {
												img src={variantUrl(item.url, 'w=80')} alt={item.alt ?? ''} class="size-full object-cover"
											} else {
												FileIcon class="size-5 text-muted-foreground"
											}
										}
										div class="grid min-w-0 grow" {
											span class="truncate text-sm" dir=ltr '{item?.filename ?? fileId}'
											if item {
												span class="flex items-center gap-1 text-xs text-muted-foreground" {
													if item.private {
														LockIcon class="size-3" aria-label={m.media_private()}
													}
													'{formatSize(item.size, getLocale())} · {item.mimeType}'
												}
											}
										}
										Button(
											type=button
											variant=ghost
											size=icon
											class="size-7 shrink-0"
											onclick={() => removeFile(fileId)}
											aria-label="{m.remove()}: {item?.filename ?? fileId}"
										) {
											XIcon class="size-4"
										}
									}
								}
							}
						} else if fileIds.length {
							ul class="flex flex-wrap gap-3" {
								each fileIds as fileId (fileId) {
									@const item = known[fileId]
									li class="relative w-28" {
										div class="flex aspect-square items-center justify-center overflow-hidden rounded-md border bg-muted" {
											if item && isImage(item) {
												img src={variantUrl(item.url, 'w=400')} alt={item.alt ?? ''} class="size-full object-cover"
											} else {
												FileIcon class="size-6 text-muted-foreground"
											}
										}
										span class="mt-1 block truncate text-xs" dir=ltr '{item?.filename ?? fileId}'
										Button(
											type=button
											variant=secondary
											size=icon
											class="absolute end-1 top-1 size-6"
											onclick={() => removeFile(fileId)}
											aria-label="{m.remove()}: {item?.filename ?? fileId}"
										) {
											XIcon class="size-3"
										}
									}
								}
							}
						}
						div class="flex flex-wrap items-center gap-2" {
							Button(
								id={inputId}
								type=button
								variant=outline
								size=sm
								onclick={() => (picking = true)}
								aria-invalid={invalid || undefined}
								aria-describedby={invalid ? errorId : undefined}
							) '{fileIds.length && !field.many ? m.replace_file() : m.choose()}'
							if !disabled {
								span class="text-xs text-muted-foreground" '{field.many ? m.upload_field_drop_many() : m.upload_field_drop()}'
							}
						}
					}
					MediaPicker bind:open={picking} mimeTypes={field.mimeTypes} many={field.many} selected={fileIds} onpick={pickFile} privacy={field.private ? 'private' : undefined}
				} else if field.type === 'money' {
					div class="flex flex-wrap items-center gap-2 sm:max-w-md" {
						Input(
							id={inputId}
							type=text
							inputmode=decimal
							autocomplete=off
							dir=ltr
							value={moneyText}
							oninput={onMoneyInput}
							placeholder={formatMoneyInput(0, currency || 'USD', locale)}
							required={field.required}
							data-json
							class="w-40 text-start tabular-nums"
							aria-invalid={invalid || undefined}
							aria-describedby={invalid ? errorId : `${inputId}-preview`}
						)
						if field.currency {
							span class="text-sm font-medium text-muted-foreground" dir=ltr '{field.currency}'
						} else {
							select(
								id="{inputId}-currency"
								class="h-9 max-w-52 rounded-md border bg-background px-2 text-sm"
								value={pickedCurrency}
								onchange={onCurrencyChange}
								aria-label="{fieldLabel(field)}: {m.money_currency()}"
								required={field.required || moneyText.trim() !== ''}
								aria-invalid={invalid || undefined}
							) {
								option value="" '{m.money_choose_currency()}'
								each currencies as option (option.code) {
									option value={option.code} '{option.name ? `${option.code} · ${option.name}` : option.code}'
								}
							}
						}
					}
					p id="{inputId}-preview" class="min-h-4 text-xs text-muted-foreground" dir=auto {
						if isMoney(value) {
							'{formatMoney(value, locale)}'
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

			if seoLength {
				p class="text-xs text-muted-foreground" '{m.seo_length({ count: String(value ?? "").length, min: seoLength[0], max: seoLength[1] })}'
			}
			if jsonError {
				p id={errorId} class="text-sm text-destructive" '{m.json_invalid()}'
			} else if invalid {
				p id={errorId} class="text-sm text-destructive" '{[moneyError, ...errors].filter(Boolean).join(" ")}'
			}
		}
	}
</template>
