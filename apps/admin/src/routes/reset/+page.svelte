<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { keepForm } from '#lib/unanswered.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let down = $state(false);
	let issues = $derived<Record<string, string[]>>(form?.issues ?? {});
	// the link was used or has expired
	let gone = $derived(!data.token || form?.status === 404);
</script>

<template lang="braceml">
	svelte:head > title '{m.reset_title()} · {m.app_name()}'

	Card class="w-full max-w-sm" {
		if gone {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.invite_gone_title()}'
				CardDescription '{m.link_gone()}'
			}
			CardContent > a href={localizeHref(resolve('/login'))} class="text-sm underline" '{m.login_title()}'
		} else {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.reset_title()}'
				CardDescription '{m.link_reset_intro()}'
			}
			CardContent {
				form method=POST class="grid gap-4" use:enhance={keepForm((none) => (down = none))} {
					if down {
						p role=alert class="text-sm text-destructive" '{m.server_unreachable()}'
					}
					input type=hidden name=token value={data.token}
					div class="grid gap-2" {
						Label for="{id}-password" '{m.new_password()}'
						Input(
							id="{id}-password"
							name=password
							type=password
							autocomplete=new-password
							required
							minlength={8}
							aria-invalid={issues.password ? true : undefined}
						)
						if issues.password {
							p class="text-sm text-destructive" '{issues.password.join(" ")}'
						}
					}
					Button type=submit '{m.reset_submit()}'
				}
			}
		}
	}
</template>
