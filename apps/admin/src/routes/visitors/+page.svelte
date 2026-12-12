<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }));
	const sure = (message: string) => ({ cancel }: { cancel: () => void }) => {
		if (!confirm(message)) cancel();
	};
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
								form method=POST action="?/resetTwoFactor" use:enhance={sure(m.visitors_two_factor_sure({ email: visitor.email }))} {
									input type=hidden name=id value={visitor.id}
									Button type=submit variant=outline size=sm '{m.visitors_two_factor_off()}'
								}
							}
							form method=POST action="?/delete" use:enhance={sure(m.visitors_delete_sure({ email: visitor.email }))} {
								input type=hidden name=id value={visitor.id}
								Button type=submit variant=destructive size=sm '{m.visitors_delete()}'
							}
						}
					}
				}
			}
		}
		if !data.visitors.length {
			p class="text-sm text-muted-foreground" '{m.visitors_none()}'
		}
	}
</template>
