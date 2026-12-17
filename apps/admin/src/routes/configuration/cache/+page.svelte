<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { PurgeDelivery } from './+page.server.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// where the config is explained, for a site that hasn't set purging up
	const docs = 'https://github.com/pavlovt/brace-cms/blob/main/docs/guide/api.md#purging-a-cdn';

	let confirming = $state(false);
	let busy = $state(false);

	let cache = $derived(data.cache);
	let providerName = $derived(
		cache.provider === 'cloudflare'
			? m.cache_provider_cloudflare()
			: cache.provider === 'fastly'
				? m.cache_provider_fastly()
				: m.cache_provider_url(),
	);
	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'medium' }));

	const statusText = (status: PurgeDelivery['status']) =>
		status === 'success' ? m.delivery_ok() : status === 'failed' ? m.delivery_failed() : m.delivery_pending();
	/** The error of the last try, or the answer that wasn't a success. */
	const lastError = (delivery: PurgeDelivery) => {
		const last = delivery.attempts.at(-1);
		if (!last || delivery.status === 'success') return '';
		return last.error ?? (last.statusCode ? `HTTP ${last.statusCode}` : '');
	};
	/** The first tags, then how many more there are. */
	const tagsText = (tags: string[]) =>
		tags.slice(0, 3).join(', ') + (tags.length > 3 ? ` +${tags.length - 3}` : '');
</script>

<template lang="braceml">
	svelte:head > title '{m.configuration_cache()} · {m.configuration_title()} · {m.app_name()}'

	h2 class="text-lg font-semibold tracking-tight" '{m.configuration_cache()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.cache_intro()}'

	if cache.configured {
		div class="mt-4 flex flex-wrap items-center gap-3" {
			p class="text-sm" '{m.cache_status_on({ provider: providerName })}'
			Button class="ms-auto" variant=destructive disabled={busy} onclick={() => (confirming = true)} '{busy ? m.cache_purging() : m.cache_purge_all()}'
		}
	} else {
		div class="mt-4 max-w-2xl rounded-md border p-4 text-sm" {
			p '{m.cache_not_configured()}'
			a href={docs} class="mt-2 inline-block underline underline-offset-4 hover:text-foreground" target=_blank rel="noreferrer" '{m.cache_docs()}'
		}
	}

	if cache.configured || cache.recent.length {
		div class="mt-8 flex flex-wrap items-center gap-2" {
			h3 class="text-base font-semibold" '{m.cache_recent()}'
			Button variant=ghost size=sm class="ms-auto" onclick={() => invalidateAll()} {
				RefreshCwIcon class="size-4"
				'{m.cache_refresh()}'
			}
		}
		div class="mt-3 rounded-md border" {
			Table {
				TableHeader > TableRow {
					TableHead '{m.cache_time()}'
					TableHead '{m.cache_tags()}'
					TableHead '{m.status()}'
					TableHead '{m.cache_attempts()}'
					TableHead '{m.cache_last_error()}'
				}
				TableBody {
					each cache.recent as delivery (delivery.id) {
						@const tags = delivery.payload.tags ?? []
						TableRow {
							TableCell class="whitespace-nowrap text-muted-foreground" '{dateFormat.format(new Date(delivery.createdAt))}'
							TableCell {
								span class="font-mono text-xs break-all" dir=ltr title={tags.join(', ')} '{tagsText(tags)}'
							}
							TableCell {
								span(
									class="rounded px-1.5 text-xs font-medium data-[status=failed]:bg-destructive/15 data-[status=failed]:text-destructive data-[status=pending]:bg-amber-500/15 data-[status=success]:bg-emerald-500/15"
									data-status={delivery.status}
								) '{statusText(delivery.status)}'
								if delivery.status === 'pending' && delivery.nextAttemptAt {
									p class="mt-1 text-xs text-muted-foreground" '{m.delivery_next({ time: dateFormat.format(new Date(delivery.nextAttemptAt)) })}'
								}
							}
							TableCell class="text-muted-foreground" '{delivery.attempts.length}'
							TableCell class="text-sm text-muted-foreground" '{lastError(delivery)}'
						}
					} else {
						TableRow > TableCell colspan={5} class="h-24 text-center text-muted-foreground" '{m.cache_no_recent()}'
					}
				}
			}
		}
	}

	AlertDialog open={confirming} onOpenChange={(open) => (confirming = open)} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.cache_purge_all_title()}'
				AlertDialogDescription '{m.cache_purge_all_confirm()}'
			}
			form(
				method=POST
				action="?/purge"
				use:enhance={() => {
					busy = true;
					return async ({ result, update }) => {
						busy = false;
						confirming = false;
						if (result.type === 'success') toast.success(m.cache_purge_queued());
						else if (result.type === 'failure' && result.data?.message) toast.error(String(result.data.message));
						else toast.error(m.cache_purge_failed());
						await update();
						// the send happens right after the purge is queued; look again once it had a moment
						if (result.type === 'success') setTimeout(() => invalidateAll(), 1500);
					};
				}}
			) {
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.cache_purge_all()}'
				}
			}
		}
	}
</template>
