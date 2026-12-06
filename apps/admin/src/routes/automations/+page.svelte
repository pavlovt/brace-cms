<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'short' }));
	const statusText = (status: string) =>
		({ pending: m.delivery_pending(), success: m.automation_ok(), failed: m.delivery_failed(), skipped: m.automation_skipped() })[status] ?? status;
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_automations()} · {m.app_name()}'

	div class="flex max-w-3xl flex-wrap items-center gap-2" {
		h1 class="text-2xl font-semibold tracking-tight" '{m.nav_automations()}'
		Button href={localizeHref(resolve('/automations/[id]', { id: 'new' }))} class="ms-auto" '{m.automation_add()}'
	}
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.automations_intro()}'

	if data.automations.length {
		ul class="mt-6 grid max-w-3xl gap-3" {
			each data.automations as item (item.id) {
				li class="rounded-md border p-4" {
					div class="flex flex-wrap items-center gap-2" {
						h2 class="font-medium" > a href={localizeHref(resolve('/automations/[id]', { id: item.id }))} class="hover:underline" '{item.definition.name}'
						if item.readOnly {
							span class="rounded bg-muted px-1.5 text-xs text-muted-foreground" '{m.automation_from_config()}'
						}
						if item.definition.enabled === false {
							span class="rounded bg-muted px-1.5 text-xs text-muted-foreground" '{m.webhook_off()}'
						}
						if !item.readOnly {
							form method=POST action="?/toggle" class="ms-auto" use:enhance={() => async ({ result, update }) => { if (result.type === 'success') toast.success(m.saved()); await update(); }} {
								input type=hidden name=id value={item.id}
								input type=hidden name=enabled value={String(item.definition.enabled === false)}
								Button type=submit variant=ghost size=sm '{item.definition.enabled === false ? m.webhook_enable() : m.webhook_disable()}'
							}
						}
					}
					p class="mt-1 font-mono text-xs text-muted-foreground" dir=ltr '{[item.definition.on.event, item.definition.on.collection ?? item.definition.on.form ?? item.definition.on.every].filter(Boolean).join(" · ")}'
					if item.lastRun {
						p class="mt-1 text-sm text-muted-foreground" '{m.automation_last_run({ status: statusText(item.lastRun.status), time: dateFormat.format(new Date(item.lastRun.at)) })}'
					}
					if item.issues.length {
						p class="mt-1 text-sm text-destructive" '{item.issues.join(" ")}'
					}
				}
			}
		}
	} else {
		p class="mt-6 text-muted-foreground" '{m.automations_none()}'
	}
</template>
