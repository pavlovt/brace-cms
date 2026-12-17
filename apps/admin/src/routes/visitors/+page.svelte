<script lang="ts">
	import { enhance } from '$app/forms';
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
	import { Input } from '#lib/components/ui/input/index.js';
	import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }));
	// the visitor and what is to be done to them, until that is confirmed
	let asking = $state<{ action: 'resetTwoFactor' | 'delete'; id: string; email: string } | null>(null);
	// the confirmed action on its way: the button waits, so one click is one request
	let busy = $state(false);
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_visitors()} · {m.app_name()}'

	div class="mx-auto grid w-full max-w-4xl gap-4 p-6" {
		h1 class="text-2xl font-semibold" '{m.nav_visitors()}'
		p class="text-sm text-muted-foreground" '{m.visitors_intro()}'
		form method=GET class="flex gap-2" {
			Input name=search value={data.search} placeholder={m.visitors_search()} aria-label={m.visitors_search()} type=search
			Button type=submit variant=outline '{m.visitors_search_button()}'
		}
		Table {
			TableHeader > TableRow {
				TableHead '{m.visitors_email()}'
				TableHead '{m.visitors_status()}'
				TableHead '{m.visitors_joined()}'
				TableHead
			}
			TableBody {
				each data.visitors as visitor (visitor.id) {
					TableRow {
						TableCell dir=ltr '{visitor.email}'
						TableCell '{visitor.disabled ? m.visitors_disabled() : visitor.verified ? m.visitors_verified() : m.visitors_unverified()}'
						TableCell '{dateFormat.format(new Date(visitor.createdAt))}'
						TableCell class="flex justify-end gap-2" {
							form method=POST action="?/disable" use:enhance {
								input type=hidden name=id value={visitor.id}
								input type=hidden name=disabled value={visitor.disabled ? 'false' : 'true'}
								Button type=submit variant=outline size=sm '{visitor.disabled ? m.visitors_enable() : m.visitors_disable()}'
							}
							if visitor.twoFactor {
								Button type=button variant=outline size=sm onclick={() => (asking = { action: 'resetTwoFactor', id: visitor.id, email: visitor.email })} '{m.visitors_two_factor_off()}'
							}
							Button type=button variant=destructive size=sm onclick={() => (asking = { action: 'delete', id: visitor.id, email: visitor.email })} '{m.visitors_delete()}'
						}
					}
				}
			}
		}
		if !data.visitors.length {
			p class="text-sm text-muted-foreground" '{m.visitors_none()}'
		}
	}

	AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open) asking = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.confirm_title()}'
				AlertDialogDescription '{asking?.action === "delete" ? m.visitors_delete_sure({ email: asking.email }) : m.visitors_two_factor_sure({ email: asking?.email ?? "" })}'
			}
			form method=POST action={`?/${asking?.action ?? 'delete'}`} use:enhance={() => { busy = true; return async ({ update }) => { busy = false; asking = null; await update(); }; }} {
				input type=hidden name=id value={asking?.id}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant={asking?.action === 'delete' ? 'destructive' : 'default'} disabled={busy} '{asking?.action === "delete" ? m.visitors_delete() : m.visitors_two_factor_off()}'
				}
			}
		}
	}
</template>
