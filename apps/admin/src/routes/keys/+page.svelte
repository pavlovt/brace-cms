<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { collectionLabel } from '@brace-cms/schema';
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
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select, SelectTrigger, SelectContent, SelectItem } from '#lib/components/ui/select/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import UnsavedGuard from '#lib/components/UnsavedGuard.svelte';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { ApiKeyInfo } from './+page.server';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let issues = $derived<Record<string, string[]>>((form && 'issues' in form ? form.issues : null) ?? {});
	let created = $derived(form && 'created' in form ? form.created : null);
	// The checkboxes don't clear on form reset, so the template remounts them after each submit,
	// ticked again only when the submit failed.
	let picked = $derived((form && 'values' in form ? form.values?.collections : null) ?? []);
	let environmentPicked = $derived(form && 'values' in form ? form.values?.environment === true : false);
	let access = $state('read');
	let busy = $state(false);
	let pendingRevoke = $state<ApiKeyInfo | null>(null);

	const accessLabel = (value: string) => (value === 'write' ? m.access_write() : m.access_read());

	function collectionNames(slugs: string[] | null) {
		if (!slugs) return m.all_collections();
		return slugs
			.map((slug) => {
				const collection = data.collections.find((c) => c.slug === slug);
				return collection ? collectionLabel(collection) : slug;
			})
			.join(', ');
	}

	let dateFormat = $derived(
		new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }),
	);

	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		toast.success(m.copied());
	}
	let createForm = $state<HTMLFormElement | null>(null);
	let guard: ReturnType<typeof UnsavedGuard>;
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_api_keys()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_api_keys()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.keys_intro()}'

	if created {
		div role=status class="mt-6 max-w-2xl rounded-md border border-primary/40 bg-primary/5 p-4" {
			p class="text-sm font-medium" '{m.key_created({ name: created.name })}'
			div class="mt-2 flex gap-2" {
				Input readonly value={created.key} class="font-mono text-xs" aria-label={created.name} dir=ltr onfocus={(e) => e.currentTarget.select()}
				Button variant=outline onclick={() => copy(created.key)} {
					CopyIcon class="size-4"
					'{m.copy()}'
				}
			}
		}
	}

	Card class="mt-6 max-w-2xl" {
		CardHeader > CardTitle > h2 class="text-base" '{m.create_key()}'
		CardContent {
			form(
				bind:this={createForm}
				method=POST
				action="?/create"
				class="grid gap-4"
				novalidate
				use:enhance={() => {
					busy = true;
					return async ({ result, update }) => {
						busy = false;
						await guard.done(result, async () => {
							await update();
							// a create that was refused keeps what was picked
							if (result.type === 'success') access = 'read';
						});
					};
				}}
			) {
				div class="grid gap-2" {
					Label for="{id}-name" '{m.key_name()}'
					Input(
						id="{id}-name"
						name=name
						required
						maxlength={100}
						aria-invalid={issues.name ? true : undefined}
						aria-describedby={issues.name ? `${id}-name-error` : undefined}
					)
					if issues.name {
						p id="{id}-name-error" class="text-sm text-destructive" '{issues.name.join(" ")}'
					}
				}
				div class="grid gap-2" {
					Label for="{id}-access" '{m.key_access()}'
					Select type=single name=access bind:value={access} {
						SelectTrigger id="{id}-access" class="w-full sm:w-72" '{accessLabel(access)}'
						SelectContent {
							SelectItem value=read label={m.access_read()} '{m.access_read()}'
							SelectItem value=write label={m.access_write()} '{m.access_write()}'
						}
					}
				}
				fieldset class="grid gap-2" {
					legend class="mb-2 text-sm font-medium" '{m.key_collections()}'
					key form {
						each data.collections as collection (collection.slug) {
							div class="flex items-center gap-2" {
								Checkbox id="{id}-c-{collection.slug}" name=collections value={collection.slug} checked={picked.includes(collection.slug)}
								Label for="{id}-c-{collection.slug}" class="font-normal" '{collectionLabel(collection)}'
							}
						}
					}
					p class="text-sm text-muted-foreground" '{m.key_collections_hint()}'
					if issues.collections {
						p class="text-sm text-destructive" '{issues.collections.join(" ")}'
					}
				}
				div class="grid gap-1" {
					key form {
						div class="flex items-center gap-2" {
							Checkbox id="{id}-environment" name=environment checked={environmentPicked} aria-describedby="{id}-environment-hint"
							Label for="{id}-environment" class="font-normal" '{m.keys_environment_label()}'
						}
					}
					p id="{id}-environment-hint" class="text-sm text-muted-foreground" '{m.keys_environment_warning()}'
					if issues.environment {
						p class="text-sm text-destructive" '{issues.environment.join(" ")}'
					}
				}
				div {
					Button type=submit disabled={busy} '{m.create_key()}'
				}
			}
		}
	}

	div class="mt-6 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.key_name()}'
				TableHead '{m.key_access()}'
				TableHead '{m.key_collections()}'
				TableHead '{m.created()}'
				TableHead '{m.last_used()}'
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.keys as key (key.id) {
					TableRow {
						TableCell {
							span class="font-medium" '{key.name}'
							span class="ms-2 font-mono text-xs text-muted-foreground" dir=ltr '{key.prefix}…'
							if key.environment {
								Badge class="ms-2" variant=outline title={m.keys_environment_tip()} '{m.keys_environment_badge()}'
							}
						}
						TableCell '{accessLabel(key.access)}'
						TableCell class="text-muted-foreground" '{collectionNames(key.collections)}'
						TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(key.createdAt))}'
						TableCell class="whitespace-nowrap text-muted-foreground" '{key.lastUsedAt ? dateFormat.format(new Date(key.lastUsedAt)) : m.never()}'
						TableCell class="text-end" {
							Button variant=ghost size=icon aria-label="{m.revoke()}: {key.name}" onclick={() => (pendingRevoke = key)} {
								Trash2Icon class="size-4"
							}
						}
					}
				} else {
					TableRow > TableCell colspan={6} class="h-24 text-center text-muted-foreground" '{m.no_keys()}'
				}
			}
		}
	}

	AlertDialog open={pendingRevoke !== null} onOpenChange={(open) => { if (!open) pendingRevoke = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.revoke_title()}'
				AlertDialogDescription '{m.revoke_description({ name: pendingRevoke?.name ?? "" })}'
			}
			form(
				method=POST
				action="?/revoke"
				use:enhance={() => async ({ result, update }) => {
					pendingRevoke = null;
					if (result.type === 'success') toast.success(m.revoked());
					// not update(): it would replace `form`, which holds what the create form shows
					if (result.type === 'success' || result.type === 'failure') await invalidateAll();
					else await update();
				}}
			) {
				input type=hidden name=id value={pendingRevoke?.id}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.revoke()}'
				}
			}
		}
	}

	UnsavedGuard bind:this={guard} form={createForm}
</template>
