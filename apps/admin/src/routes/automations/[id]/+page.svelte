<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button, buttonVariants } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import UnsavedGuard from '#lib/components/UnsavedGuard.svelte';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let readOnly = $derived(data.automation?.readOnly ?? false);
	// after a test or a refused save, what was typed stays
	let text = $derived(form && 'text' in form ? String(form.text) : data.text);
	let issues = $derived<string[]>((form && 'issues' in form ? form.issues : null) ?? data.automation?.issues ?? []);
	let test = $derived(form && 'test' in form ? form.test : null);
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'medium' }));
	const statusText = (status: string) =>
		({ pending: m.delivery_pending(), success: m.automation_ok(), failed: m.delivery_failed(), skipped: m.automation_skipped() })[status] ?? status;
	let name = $derived(data.automation?.definition.name ?? m.automation_add());
	let definitionForm = $state<HTMLFormElement | null>(null);
	let guard: ReturnType<typeof UnsavedGuard>;
	let deleting = $state(false);
	// the delete on its way: the button waits, so one click is one request
	let busy = $state(false);
</script>

<template lang="braceml">
	svelte:head > title '{name} · {m.app_name()}'

	a href={localizeHref(resolve('/automations'))} class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" {
		ArrowLeftIcon class="size-4 rtl:rotate-180"
		'{m.nav_automations()}'
	}
	h1 class="mt-2 text-2xl font-semibold tracking-tight" '{name}'
	if readOnly {
		p role=note class="mt-2 max-w-2xl rounded-md border bg-muted/50 p-3 text-sm text-muted-foreground" '{m.automation_read_only()}'
	}

	form(
		bind:this={definitionForm}
		method=POST
		action="?/save"
		class="mt-6 grid max-w-3xl gap-4"
		novalidate
		use:enhance={({ action }) => async ({ result, update }) => {
			if ((result.type === 'success' && result.data?.saved) || (result.type === 'redirect' && action.search === '?/save')) toast.success(m.saved());
			// a test stores nothing
			if (action.search === '?/test') await update({ reset: false });
			else await guard.done(result, () => update({ reset: false }));
		}}
	) {
		if issues.length {
			ul role=alert class="grid gap-1 text-sm text-destructive" {
				each issues as issue, n (n) {
					li '{issue}'
				}
			}
		}
		div class="grid gap-2" {
			Label for="{id}-definition" '{m.automation_definition()}'
			Textarea id="{id}-definition" name=definition value={text} readonly={readOnly} rows={18} dir=ltr spellcheck=false class="font-mono text-xs"
			p class="text-sm text-muted-foreground" '{m.automation_definition_hint()}'
		}
		div class="flex flex-wrap items-center gap-2" {
			if !readOnly {
				Button type=submit '{m.save()}'
			}
			if data.automation {
				a href={resolve('/automations/[id]/export', { id: data.automation.id })} download class={buttonVariants({ variant: 'outline' })} '{m.automation_export()}'
			}
		}

		fieldset class="grid gap-3 rounded-md border p-4" {
			legend class="px-1 text-sm font-medium" '{m.automation_test()}'
			p class="text-sm text-muted-foreground" '{m.automation_test_hint()}'
			div class="grid gap-2" {
				Label for="{id}-entry" '{m.automation_test_entry()}'
				Input id="{id}-entry" name=entry dir=ltr
			}
			div class="grid gap-2" {
				Label for="{id}-sample" '{m.automation_test_form()}'
				Textarea id="{id}-sample" name=sample rows={3} dir=ltr spellcheck=false class="font-mono text-xs"
			}
			div {
				Button type=submit variant=outline formaction="?/test" '{m.automation_test_run()}'
			}
			if test {
				div role=status class="grid gap-3 text-sm" {
					if test.conditions.length {
						ul class="grid gap-1" {
							each test.conditions as condition, n (n) {
								li {
									'{condition.ok ? "✓" : "✗"}'
									code class="ms-1" dir=ltr '{condition.name}'
								}
							}
						}
					}
					ol class="grid gap-2" {
						each test.actions as action, n (n) {
							li class="rounded border p-2" {
								p class="font-medium" '{action.allowed ? "✓" : "✗"} {action.type}'
								if action.reason {
									p class="text-destructive" '{action.reason}'
								}
								pre class="mt-1 overflow-x-auto text-xs text-muted-foreground" dir=ltr '{JSON.stringify(action.rendered, null, 2)}'
							}
						}
					}
				}
			}
		}
	}

	if data.automation && !readOnly {
		Button type=button variant=ghost class="mt-4 text-destructive" onclick={() => (deleting = true)} '{m.delete()}'
		AlertDialog open={deleting} onOpenChange={(open) => (deleting = open)} {
			AlertDialogContent {
				AlertDialogHeader {
					AlertDialogTitle '{m.confirm_title()}'
					AlertDialogDescription '{m.automation_delete_confirm()}'
				}
				form method=POST action="?/delete" use:enhance={() => { busy = true; return async ({ result, update }) => { busy = false; deleting = false; await guard.done(result, () => update()); }; }} {
					AlertDialogFooter {
						AlertDialogCancel type=button '{m.cancel()}'
						Button type=submit variant=destructive disabled={busy} '{m.delete()}'
					}
				}
			}
		}
	}

	if data.automation {
		section class="mt-8 max-w-3xl" aria-labelledby="runs-heading" {
			h2 id="runs-heading" class="text-sm font-medium" '{m.automation_runs()}'
			if data.runs.length {
				ol class="mt-2 grid gap-2 text-sm" {
					each data.runs as run (run.id) {
						li class="rounded border p-2" {
							div class="flex flex-wrap items-center gap-2" {
								span(
									class="rounded px-1.5 text-xs font-medium data-[status=failed]:bg-destructive/15 data-[status=failed]:text-destructive data-[status=pending]:bg-amber-500/15 data-[status=success]:bg-emerald-500/15"
									data-status={run.status}
								) '{statusText(run.status)}'
								span dir=ltr '{run.event}'
								if run.collection && run.entryId {
									a href={localizeHref(resolve('/[collection]/[id]', { collection: run.collection, id: run.entryId }))} class="text-xs hover:underline" dir=ltr '{run.collection}/{run.entryId}'
								}
								span class="ms-auto text-xs text-muted-foreground" '{dateFormat.format(new Date(run.createdAt))}'
							}
							if run.log.length {
								ul class="mt-1 grid gap-0.5 text-xs text-muted-foreground" dir=ltr {
									each run.log as line, n (n) {
										li '{line.ok ? "✓" : "✗"} {line.action} {line.error ?? ""}'
									}
								}
							}
						}
					}
				}
			} else {
				p class="mt-2 text-sm text-muted-foreground" '{m.automation_no_runs()}'
			}
		}
	}

	UnsavedGuard bind:this={guard} form={readOnly ? null : definitionForm} ignore={['entry', 'sample']}
</template>
