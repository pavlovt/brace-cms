<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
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
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let issues = $derived<Record<string, string[]>>((form && 'issues' in form ? form.issues : null) ?? {});
	let values = $derived(form && 'values' in form ? form.values : null);
	const select = 'h-9 rounded-md border bg-background px-3 text-sm';
	let createForm = $state<HTMLFormElement | null>(null);
	let guard: ReturnType<typeof UnsavedGuard>;
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_redirects()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_redirects()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.redirects_intro()}'

	form method=POST action="?/create" class="mt-6 flex flex-wrap items-end gap-3" novalidate bind:this={createForm} use:enhance={() => async ({ result, update }) => guard.done(result, () => update())} {
		div class="grid gap-2" {
			Label for="{id}-from" '{m.redirect_from()}'
			Input id="{id}-from" name=from dir=ltr placeholder="/old-page" value={values?.from ?? ''} aria-invalid={issues.from ? true : undefined}
		}
		div class="grid gap-2" {
			Label for="{id}-to" '{m.redirect_to()}'
			Input id="{id}-to" name=to dir=ltr placeholder="/new-page" value={values?.to ?? ''} aria-invalid={issues.to ? true : undefined}
		}
		div class="grid gap-2" {
			Label for="{id}-status" '{m.redirect_kind()}'
			select id="{id}-status" name=status class={select} {
				option value="301" '{m.redirect_permanent()}'
				option value="302" selected={values?.status === 302} '{m.redirect_temporary()}'
			}
		}
		if data.locales.length {
			div class="grid gap-2" {
				Label for="{id}-locale" '{m.redirect_locale()}'
				select id="{id}-locale" name=locale class={select} {
					option value="" '{m.redirect_all_locales()}'
					each data.locales as code (code) {
						option value={code} selected={values?.locale === code} '{code}'
					}
				}
			}
		}
		Button type=submit '{m.add_redirect()}'
	}
	each Object.entries(issues) as [name, messages] (name) {
		p class="mt-2 text-sm text-destructive" role=alert '{name}: {messages.join(" ")}'
	}

	div class="mt-6 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.redirect_from()}'
				TableHead '{m.redirect_to()}'
				TableHead '{m.redirect_kind()}'
				if data.locales.length {
					TableHead '{m.redirect_locale()}'
				}
				TableHead class="w-0" > span class="sr-only" '{m.actions()}'
			}
			TableBody {
				each data.redirects as redirect (redirect.id) {
					TableRow {
						TableCell class="font-mono text-xs" > bdi dir=ltr '{redirect.from}'
						TableCell class="font-mono text-xs" > bdi dir=ltr '{redirect.to}'
						TableCell class="whitespace-nowrap text-muted-foreground" '{redirect.status}{redirect.auto ? ` · ${m.redirect_auto()}` : ""}'
						if data.locales.length {
							TableCell class="text-muted-foreground" '{redirect.locale ?? m.redirect_all_locales()}'
						}
						TableCell class="text-end" {
							form(
								method=POST
								action="?/remove"
								use:enhance={() => async ({ result, update }) => {
									if (result.type === 'success') toast.success(m.deleted());
									// not update(): it would replace `form`, which holds what the create form shows
									if (result.type === 'success' || result.type === 'failure') await invalidateAll();
									else await update();
								}}
							) {
								input type=hidden name=id value={redirect.id}
								Button type=submit variant=ghost size=icon aria-label="{m.delete()}: {redirect.from}" {
									Trash2Icon class="size-4"
								}
							}
						}
					}
				} else {
					TableRow > TableCell colspan={data.locales.length ? 5 : 4} class="h-24 text-center text-muted-foreground" '{m.no_redirects()}'
				}
			}
		}
	}

	UnsavedGuard bind:this={guard} form={createForm}
</template>
