<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { keepForm } from '#lib/unanswered.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let gone = $derived(!data.token || form?.gone);
	let down = $state(false);
</script>

<template lang="braceml">
	svelte:head > title '{m.link_sign_in_title()} · {m.app_name()}'

	Card class="w-full max-w-sm" {
		if gone {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.invite_gone_title()}'
				CardDescription '{m.link_gone()}'
			}
			CardContent > a href={localizeHref(resolve('/login'))} class="text-sm underline" '{m.login_title()}'
		} else {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.link_sign_in_title()}'
				CardDescription '{m.link_sign_in_intro()}'
			}
			CardContent {
				form method=POST class="grid gap-4" use:enhance={keepForm((none) => (down = none))} {
					if down {
						p role=alert class="text-sm text-destructive" '{m.server_unreachable()}'
					}
					input type=hidden name=token value={data.token}
					Button type=submit '{m.login()}'
				}
			}
		}
	}
</template>
