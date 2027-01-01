<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { query } from 'getby.js/svelte';
	import { useClient } from 'getby.js/sveltekit';
	import { whose } from '#lib/client.js';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import UnsavedGuard from '#lib/components/UnsavedGuard.svelte';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Attempt = { at: string; statusCode: number | null; error: string | null; durationMs: number };
	type Delivery = { id: number; event: string; status: 'pending' | 'success' | 'failed'; attempts: Attempt[]; nextAttemptAt: string | null; createdAt: string };

	const id = $props.id();
	const events = ['entry.publish', 'entry.unpublish', 'entry.delete', 'entry.stage', 'release.publish', 'form.submit'];
	const eventLabel = (event: string) =>
		({
			'entry.publish': m.event_publish(),
			'entry.unpublish': m.event_unpublish(),
			'entry.delete': m.event_delete(),
			'entry.stage': m.event_stage(),
			'release.publish': m.event_release(),
		'form.submit': m.event_form(),
			ping: m.event_ping(),
		})[event] ?? event;

	let issues = $derived<Record<string, string[]>>((form && 'issues' in form ? form.issues : null) ?? {});
	let values = $derived(form && 'values' in form ? form.values : null);
	let busy = $state(false);

	// the delivery log of the webhook that is open, reloaded after Test or Resend
	let openLog = $state<string | null>(null);
	const log = query<Delivery[]>(useClient(), () =>
		openLog ? { url: resolve('/webhooks/[id]/deliveries', { id: openLog }), cache: whose() } : null,
	);
	let deliveries = $derived(log.current);

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'medium' }));

	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		toast.success(m.copied());
	}

	/** After an action: a toast, then the page and the open log reload. */
	const done = (message: string) => () => async ({ result, update }: { result: { type: string }; update: () => Promise<void> }) => {
		if (result.type === 'success') toast.success(message);
		// not update(): it would replace `form`, which holds what the create form shows
		if (result.type === 'success' || result.type === 'failure') await invalidateAll();
		else await update();
		// a send happens right after the action answers; give it a moment before reloading the log
		setTimeout(() => void log.refetch(), 500);
	};
	let createForm = $state<HTMLFormElement | null>(null);
	let guard: ReturnType<typeof UnsavedGuard>;
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_webhooks()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_webhooks()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.webhooks_intro()}'

	Card class="mt-6 max-w-2xl" {
		CardHeader > CardTitle > h2 class="text-base" '{m.add_webhook()}'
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
						if (result.type === 'success') toast.success(m.saved());
						await guard.done(result, () => update());
					};
				}}
			) {
				div class="grid gap-2" {
					Label for="{id}-name" '{m.key_name()}'
					Input id="{id}-name" name=name value={values?.name ?? ''} aria-invalid={issues.name ? true : undefined}
					if issues.name {
						p class="text-sm text-destructive" '{issues.name.join(" ")}'
					}
				}
				div class="grid gap-2" {
					Label for="{id}-url" '{m.webhook_url()}'
					Input id="{id}-url" name=url type=url dir=ltr placeholder="https://" value={values?.url ?? ''} aria-invalid={issues.url ? true : undefined}
					if issues.url {
						p class="text-sm text-destructive" '{issues.url.join(" ")}'
					}
				}
				fieldset class="grid gap-2" {
					legend class="mb-2 text-sm font-medium" '{m.webhook_events()}'
					key form {
						each events as event (event) {
							div class="flex items-center gap-2" {
								Checkbox id="{id}-{event}" name=events value={event} checked={values?.events.includes(event) ?? event === 'entry.publish'}
								Label for="{id}-{event}" class="font-normal" '{eventLabel(event)}'
							}
						}
					}
					if issues.events {
						p class="text-sm text-destructive" '{issues.events.join(" ")}'
					}
				}
				div {
					Button type=submit disabled={busy} '{m.add_webhook()}'
				}
			}
		}
	}

	if data.webhooks.length {
		ul class="mt-6 grid max-w-3xl gap-4" {
			each data.webhooks as hook (hook.id) {
				li class="rounded-md border p-4" {
					div class="flex flex-wrap items-center gap-2" {
						h2 class="font-medium" '{hook.name}'
						if !hook.enabled {
							span class="rounded bg-muted px-1.5 text-xs text-muted-foreground" '{m.webhook_off()}'
						}
						div class="ms-auto flex flex-wrap gap-1" {
							form method=POST action="?/test" use:enhance={done(m.webhook_test_sent())} {
								input type=hidden name=id value={hook.id}
								Button type=submit variant=outline size=sm onclick={() => (openLog = hook.id)} '{m.webhook_test()}'
							}
							form method=POST action="?/toggle" use:enhance={done(m.saved())} {
								input type=hidden name=id value={hook.id}
								input type=hidden name=enabled value={String(!hook.enabled)}
								Button type=submit variant=ghost size=sm '{hook.enabled ? m.webhook_disable() : m.webhook_enable()}'
							}
							form method=POST action="?/delete" use:enhance={done(m.deleted())} {
								input type=hidden name=id value={hook.id}
								Button type=submit variant=ghost size=sm class="text-destructive" '{m.delete()}'
							}
						}
					}
					p class="mt-1 break-all font-mono text-xs text-muted-foreground" dir=ltr '{hook.url}'
					p class="mt-1 text-sm text-muted-foreground" '{hook.events.map(eventLabel).join(", ")}'
					div class="mt-3 flex items-center gap-2" {
						Label for="{id}-secret-{hook.id}" class="shrink-0 text-xs text-muted-foreground" '{m.webhook_secret()}'
						Input id="{id}-secret-{hook.id}" readonly value={hook.secret} dir=ltr class="h-8 font-mono text-xs" onfocus={(e) => e.currentTarget.select()}
						Button variant=outline size=icon class="size-8" onclick={() => copy(hook.secret)} aria-label={m.copy()} {
							CopyIcon class="size-4"
						}
					}
					details class="mt-3" open={openLog === hook.id} ontoggle={(e) => { if (e.currentTarget.open) openLog = hook.id; else if (openLog === hook.id) openLog = null; }} {
						summary class="cursor-pointer text-sm font-medium" '{m.webhook_deliveries()}'
						if openLog === hook.id {
							if deliveries {
								if deliveries.length {
									ol class="mt-2 grid gap-2 text-sm" {
										each deliveries as delivery (delivery.id) {
											li class="rounded border p-2" {
												div class="flex flex-wrap items-center gap-2" {
													span(
														class="rounded px-1.5 text-xs font-medium data-[status=failed]:bg-destructive/15 data-[status=failed]:text-destructive data-[status=pending]:bg-amber-500/15 data-[status=success]:bg-emerald-500/15"
														data-status={delivery.status}
													) '{delivery.status === "success" ? m.delivery_ok() : delivery.status === "failed" ? m.delivery_failed() : m.delivery_pending()}'
													span '{eventLabel(delivery.event)}'
													span class="text-xs text-muted-foreground" '{dateFormat.format(new Date(delivery.createdAt))}'
													form method=POST action="?/resend" class="ms-auto" use:enhance={done(m.webhook_resent())} {
														input type=hidden name=delivery value={delivery.id}
														Button type=submit variant=ghost size=sm '{m.webhook_resend()}'
													}
												}
												ul class="mt-1 grid gap-0.5 text-xs text-muted-foreground" {
													each delivery.attempts as attempt, n (n) {
														li '{dateFormat.format(new Date(attempt.at))} · {attempt.error ?? attempt.statusCode} · {attempt.durationMs} ms'
													}
												}
												if delivery.status === 'pending' && delivery.nextAttemptAt {
													p class="mt-1 text-xs text-muted-foreground" '{m.delivery_next({ time: dateFormat.format(new Date(delivery.nextAttemptAt)) })}'
												}
											}
										}
									}
								} else {
									p class="mt-2 text-sm text-muted-foreground" '{m.no_deliveries()}'
								}
							} else if !log.error {
								p class="mt-2 text-sm text-muted-foreground" '{m.loading()}'
							}
							if log.error {
								p class="mt-2 text-sm text-destructive" '{m.load_failed()}'
							}
						}
					}
				}
			}
		}
	} else {
		p class="mt-6 text-muted-foreground" '{m.no_webhooks()}'
	}

	UnsavedGuard bind:this={guard} form={createForm}
</template>
