<script lang="ts">
	import { deserialize } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import { flagKeyPattern, flagTypes, maxFlagDescription, maxFlagKeyLength, flagsSlug, type FlagType } from '@brace-cms/schema';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		Sheet,
		SheetContent,
		SheetHeader,
		SheetTitle,
		SheetDescription,
		SheetFooter,
	} from '#lib/components/ui/sheet/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { flagValueLine, flagValueText, parseFlagValue, typedSecret, type AdminFlag } from '#lib/flags.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const id = $props.id();
	const select = 'h-9 w-full rounded-md border bg-background px-3 text-sm sm:w-56';

	/** A change waiting for the answer to "this is production, sure?": a switch that was flipped, or the edit sheet's Save. */
	type Change = { flag: AdminFlag; enabled?: boolean; value?: string; from: 'switch' | 'edit' };
	let confirming = $state<Change | null>(null);
	let busyKey = $state<string | null>(null);
	// remounts the switches, which show what was flipped, so a refused or cancelled change flips back
	let generation = $state(0);

	let editing = $state<AdminFlag | null>(null);
	let editText = $state('');
	let editEnabled = $state(true);
	let editInvalid = $derived(editing !== null && !parseFlagValue(editing.type, editText).ok);

	let adding = $state(false);
	let addingBusy = $state(false);
	let newKey = $state('');
	let newType = $state<FlagType>('boolean');
	let newDescription = $state('');
	let newPublic = $state(false);
	let newProduction = $state(false);
	let newEnabled = $state(false);
	let newValue = $state('');
	let keyProblem = $derived(
		newKey === ''
			? ''
			: newKey.length > maxFlagKeyLength || !flagKeyPattern.test(newKey) || newKey in Object.prototype
				? m.flags_key_invalid()
				: data.flags.some((flag) => flag.key === newKey)
					? m.flags_key_exists()
					: '',
	);
	let newInvalid = $derived(newType !== 'boolean' && !parseFlagValue(newType, newValue).ok);
	let newSecret = $derived(typedSecret(newKey, newType, newValue));
	let editSecret = $derived(editing !== null && typedSecret(editing.key, editing.type, editText));

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));
	const typeName = (type: string) =>
		type === 'boolean'
			? m.flags_type_boolean()
			: type === 'string'
				? m.flags_type_string()
				: type === 'number'
					? m.flags_type_number()
					: m.flags_type_json();
	const invalidValue = (type: string) => (type === 'number' ? m.flags_value_number() : m.flags_value_json());
	const when = (at: string) => dateFormat.format(new Date(at));

	/** Sends a form to one of the page's actions; the message says why it failed. */
	async function post(action: string, body: FormData): Promise<{ ok: true } | { ok: false; message: string }> {
		try {
			const res = await fetch(`?/${action}`, { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } });
			const result = deserialize(await res.text());
			if (result.type === 'success') return { ok: true };
			if (result.type === 'redirect') {
				await goto(result.location);
				return { ok: false, message: '' };
			}
			const message = result.type === 'failure' ? result.data?.message : undefined;
			return { ok: false, message: typeof message === 'string' ? message : m.flags_error_failed() };
		} catch {
			return { ok: false, message: m.flags_error_failed() };
		}
	}

	async function send(change: Change) {
		confirming = null;
		const { flag } = change;
		busyKey = flag.key;
		const body = new FormData();
		body.set('key', flag.key);
		body.set('type', flag.type);
		body.set('id', flag.entry?.id ?? '');
		if (change.enabled !== undefined) body.set('enabled', change.enabled ? '1' : '0');
		if (change.value !== undefined) body.set('value', change.value);
		const done = await post('change', body);
		if (done.ok) {
			toast.success(m.flags_changed({ key: flag.key }));
			editing = null;
		} else if (done.message) toast.error(done.message);
		await invalidateAll();
		generation++;
		busyKey = null;
	}

	/** A production flag asks first. */
	function request(change: Change) {
		if (change.flag.production) confirming = change;
		else void send(change);
	}

	function openEdit(flag: AdminFlag) {
		editText = flagValueText(flag.type, flag.entry?.value ?? flag.default);
		editEnabled = flag.entry ? flag.entry.enabled !== false : true;
		editing = flag;
	}

	function saveEdit() {
		if (editing && !editInvalid) request({ flag: editing, enabled: editEnabled, value: editText, from: 'edit' });
	}

	function openNew() {
		newKey = '';
		newType = 'boolean';
		newDescription = '';
		newPublic = false;
		newProduction = false;
		newEnabled = false;
		newValue = '';
		adding = true;
	}

	async function createFlag() {
		if (addingBusy || !newKey || keyProblem || newInvalid) return;
		addingBusy = true;
		const body = new FormData();
		body.set('key', newKey);
		body.set('type', newType);
		body.set('description', newDescription);
		if (newPublic) body.set('public', '1');
		if (newProduction) body.set('production', '1');
		if (newType === 'boolean') body.set('enabled', newEnabled ? '1' : '0');
		else body.set('value', newValue);
		const done = await post('create', body);
		addingBusy = false;
		if (done.ok) {
			toast.success(m.flags_created({ key: newKey }));
			adding = false;
			await invalidateAll();
		} else if (done.message) toast.error(done.message);
	}
</script>

<template lang="braceml">
	svelte:head > title '{m.configuration_flags()} · {m.configuration_title()} · {m.app_name()}'

	div class="flex flex-wrap items-center gap-2" {
		h2 class="text-lg font-semibold tracking-tight" '{m.configuration_flags()}'
		div class="ms-auto flex flex-wrap gap-2" {
			Button variant=outline href={resolve('/configuration/flags/export')} download="flags.json" data-sveltekit-reload {
				DownloadIcon class="size-4"
				'{m.flags_export()}'
			}
			Button disabled={!data.mayCreate} onclick={openNew} {
				PlusIcon class="size-4"
				'{m.flags_new()}'
			}
		}
	}
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.flags_intro()}'
	if !data.mayChange {
		p class="mt-3 max-w-2xl rounded-md border p-3 text-sm" role=status '{m.flags_read_only()}'
	}
	if data.truncated {
		p class="mt-3 text-sm text-muted-foreground" '{m.flags_truncated({ count: data.flags.length })}'
	}

	div class="mt-4 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.flags_col_flag()}'
				TableHead '{m.flags_col_type()}'
				TableHead '{m.flags_col_value()}'
				TableHead '{m.status()}'
				TableHead '{m.flags_col_change()}'
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.flags as flag (flag.key) {
					@const pending = flag.entry ? !flag.entry.published || flag.entry.hasDraftChanges : false
					@const locked = !data.mayChange || pending || busyKey === flag.key
					TableRow {
						TableCell class="align-top" {
							span class="font-mono text-sm font-medium break-all" dir=ltr '{flag.key}'
							if flag.description {
								p class="mt-0.5 max-w-md text-sm text-muted-foreground" '{flag.description}'
							}
							if flag.looksSecret {
								p class="mt-1 flex max-w-md items-start gap-1.5 text-sm text-destructive" {
									TriangleAlertIcon class="mt-0.5 size-4 shrink-0"
									span '{m.flags_secret_warning()}'
								}
							}
						}
						TableCell class="align-top text-sm text-muted-foreground" '{typeName(flag.type)}'
						TableCell class="align-top" {
							if flag.type === 'boolean' {
								key generation {
									Switch(
										checked={flag.effective === true}
										disabled={locked}
										aria-label={flag.key}
										onCheckedChange={(on) => request({ flag, enabled: on, from: 'switch' })}
									)
								}
							} else if flag.effective === null || flag.effective === undefined {
								span class="text-sm text-muted-foreground" '{m.flags_no_value()}'
							} else {
								span class="font-mono text-xs break-all" dir=ltr title={flagValueLine(flag.effective)} '{flagValueLine(flag.effective)}'
							}
							if !flag.entry {
								p class="mt-1 text-xs text-muted-foreground" '{m.flags_from_config()}'
							}
						}
						TableCell class="align-top" {
							div class="flex flex-wrap gap-1" {
								if flag.production {
									Badge variant=outline '{m.flags_badge_production()}'
								}
								if flag.setting {
									Badge variant=outline '{m.flags_badge_setting()}'
								}
								if flag.public {
									Badge variant=outline '{m.flags_badge_public()}'
								}
								if flag.stale {
									Badge variant=destructive title={m.flags_tip_stale({ when: flag.lastReadAt ? when(flag.lastReadAt) : m.never() })} '{m.flags_badge_stale()}'
								}
								if pending {
									Badge variant=secondary title={m.flags_tip_draft()} '{m.flags_badge_draft()}'
								}
								if flag.entry && flag.entry.overrides.length > 0 {
									Badge variant=secondary title={m.flags_tip_overrides()} '{m.flags_badge_overrides()}'
								}
							}
						}
						TableCell class="align-top text-sm" {
							if flag.lastChange {
								p '{flag.lastChange.by ? m.flags_last_change({ when: when(flag.lastChange.at), who: flag.lastChange.by }) : when(flag.lastChange.at)}'
							} else {
								p class="text-muted-foreground" '{m.flags_no_change()}'
							}
							p class="mt-0.5 text-xs text-muted-foreground" '{flag.lastReadAt ? m.flags_last_read({ when: when(flag.lastReadAt) }) : m.flags_not_read()}'
						}
						TableCell class="whitespace-nowrap text-end align-top" {
							if flag.type !== 'boolean' {
								Button variant=outline size=sm disabled={locked} aria-label={m.flags_edit_label({ key: flag.key })} onclick={() => openEdit(flag)} '{m.edit()}'
							}
							if flag.entry {
								a(
									href={localizeHref(resolve('/[collection]/[id]', { collection: flagsSlug, id: flag.entry.id }))}
									class="inline-flex size-9 items-center justify-center rounded-md hover:bg-muted"
									aria-label={m.flags_open_entry({ key: flag.key })}
								) {
									ExternalLinkIcon class="size-4"
								}
							}
						}
					}
				} else {
					TableRow > TableCell colspan={6} class="h-24 text-center text-muted-foreground" '{m.flags_empty()}'
				}
			}
		}
	}

	Sheet open={editing !== null} onOpenChange={(open) => { if (!open) editing = null; }} {
		SheetContent class="overflow-y-auto data-[side=end]:w-full data-[side=end]:sm:max-w-lg" {
			if editing {
				SheetHeader {
					SheetTitle '{m.flags_edit_title({ key: editing.key })}'
					SheetDescription '{m.flags_edit_intro()}'
				}
				form class="grid gap-4 px-4" novalidate onsubmit={(e) => { e.preventDefault(); saveEdit(); }} {
					div class="grid gap-2" {
						Label for="{id}-edit-value" '{m.flags_value()}'
						if editing.type === 'json' {
							Textarea id="{id}-edit-value" bind:value={editText} rows={8} dir=ltr spellcheck=false class="font-mono text-xs" aria-invalid={editInvalid ? true : undefined}
						} else {
							Input id="{id}-edit-value" bind:value={editText} dir={editing.type === 'number' ? 'ltr' : undefined} inputmode={editing.type === 'number' ? 'decimal' : undefined} aria-invalid={editInvalid ? true : undefined}
						}
						if editInvalid {
							p class="text-sm text-destructive" '{invalidValue(editing.type)}'
						}
						if editSecret {
							p class="flex items-start gap-1.5 text-sm text-destructive" {
								TriangleAlertIcon class="mt-0.5 size-4 shrink-0"
								span '{m.flags_secret_warning()}'
							}
						}
					}
					div class="flex items-center gap-2" {
						Switch id="{id}-edit-enabled" bind:checked={editEnabled}
						Label for="{id}-edit-enabled" '{m.flags_in_force()}'
					}
					p class="-mt-2 text-sm text-muted-foreground" '{m.flags_in_force_hint()}'
					SheetFooter class="px-0" {
						Button type=submit disabled={editInvalid || busyKey !== null} '{m.save()}'
					}
				}
			}
		}
	}

	Sheet open={adding} onOpenChange={(open) => (adding = open)} {
		SheetContent class="overflow-y-auto data-[side=end]:w-full data-[side=end]:sm:max-w-lg" {
			SheetHeader {
				SheetTitle '{m.flags_new()}'
				SheetDescription '{m.flags_new_intro()}'
			}
			form class="grid gap-4 px-4" novalidate onsubmit={(e) => { e.preventDefault(); createFlag(); }} {
				div class="grid gap-2" {
					Label for="{id}-key" '{m.flags_key()}'
					Input id="{id}-key" bind:value={newKey} maxlength={maxFlagKeyLength} dir=ltr autocomplete=off spellcheck=false class="font-mono" aria-invalid={keyProblem ? true : undefined} aria-describedby="{id}-key-hint"
					p id="{id}-key-hint" class="text-sm {keyProblem ? 'text-destructive' : 'text-muted-foreground'}" '{keyProblem || m.flags_key_hint()}'
				}
				div class="grid gap-2" {
					Label for="{id}-type" '{m.flags_type()}'
					select id="{id}-type" class={select} bind:value={newType} {
						each flagTypes as type (type) {
							option value={type} '{typeName(type)}'
						}
					}
				}
				div class="grid gap-2" {
					Label for="{id}-description" '{m.flags_description()}'
					Input id="{id}-description" bind:value={newDescription} maxlength={maxFlagDescription}
				}
				if newType === 'boolean' {
					div class="flex items-center gap-2" {
						Switch id="{id}-enabled" bind:checked={newEnabled}
						Label for="{id}-enabled" '{m.flags_start_on()}'
					}
				} else {
					div class="grid gap-2" {
						Label for="{id}-value" '{m.flags_value()}'
						if newType === 'json' {
							Textarea id="{id}-value" bind:value={newValue} rows={6} dir=ltr spellcheck=false class="font-mono text-xs" aria-invalid={newInvalid ? true : undefined}
						} else {
							Input id="{id}-value" bind:value={newValue} dir={newType === 'number' ? 'ltr' : undefined} inputmode={newType === 'number' ? 'decimal' : undefined} aria-invalid={newInvalid ? true : undefined}
						}
						if newInvalid {
							p class="text-sm text-destructive" '{invalidValue(newType)}'
						}
					}
				}
				if newSecret {
					p class="flex items-start gap-1.5 text-sm text-destructive" {
						TriangleAlertIcon class="mt-0.5 size-4 shrink-0"
						span '{m.flags_secret_warning()}'
					}
				}
				div class="grid gap-1" {
					div class="flex items-center gap-2" {
						Checkbox id="{id}-public" bind:checked={newPublic}
						Label for="{id}-public" class="font-normal" '{m.flags_public()}'
					}
					p class="ps-6 text-sm text-muted-foreground" '{m.flags_public_hint()}'
				}
				div class="grid gap-1" {
					div class="flex items-center gap-2" {
						Checkbox id="{id}-production" bind:checked={newProduction}
						Label for="{id}-production" class="font-normal" '{m.flags_production()}'
					}
					p class="ps-6 text-sm text-muted-foreground" '{m.flags_production_hint()}'
				}
				SheetFooter class="px-0" {
					Button type=submit disabled={addingBusy || !newKey || !!keyProblem || newInvalid} '{m.flags_create()}'
				}
			}
		}
	}

	AlertDialog(
		open={confirming !== null}
		onOpenChange={(open) => {
			if (open) return;
			// a switch that was flipped goes back
			if (confirming?.from === 'switch') generation++;
			confirming = null;
		}}
	) {
		AlertDialogContent {
			if confirming {
				AlertDialogHeader {
					AlertDialogTitle '{m.flags_confirm_title({ key: confirming.flag.key })}'
					AlertDialogDescription '{m.flags_confirm_text()}'
				}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=button onclick={() => confirming && send(confirming)} '{m.flags_confirm_action()}'
				}
			}
		}
	}
</template>
