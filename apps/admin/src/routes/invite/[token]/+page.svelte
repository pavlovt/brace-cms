<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { unanswered } from '#lib/unanswered.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let busy = $state(false);
	let down = $state(false);
	let issues = $derived<Record<string, string[]>>(form?.issues ?? {});
	// the link stopped working while the page was open, or the email got an account meanwhile
	let gone = $derived(!data.invite || form?.status === 404);
	let title = $derived(data.invite?.reset ? m.reset_title() : m.invite_title());
</script>

<template lang="braceml">
	svelte:head > title '{title} · {m.app_name()}'

	Card class="w-full max-w-sm" {
		if gone {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.invite_gone_title()}'
				CardDescription '{m.invite_gone()}'
			}
			CardContent > a href={localizeHref(resolve('/login'))} class="text-sm underline" '{m.login_title()}'
		} else {
			CardHeader {
				CardTitle > h1 class="text-xl" '{title}'
				CardDescription '{data.invite?.reset ? m.reset_intro({ email: data.invite.email }) : m.invite_intro({ email: data.invite?.email ?? "" })}'
			}
			CardContent {
				form(
					method=POST
					class="grid gap-4"
					use:enhance={() => {
						busy = true;
						down = false;
						return async ({ result, update }) => {
							busy = false;
							// no answer: the form stays, with what was typed
							if (unanswered(result)) down = true;
							else await update();
						};
					}}
				) {
					if form?.status === 409 {
						p role=alert class="text-sm text-destructive" '{m.invite_email_taken()}'
					}
					if down {
						p role=alert class="text-sm text-destructive" '{m.server_unreachable()}'
					}
					input type=email name=email autocomplete=username value={data.invite?.email} hidden readonly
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
							aria-describedby={issues.password ? `${id}-password-error` : undefined}
						)
						if issues.password {
							p id="{id}-password-error" class="text-sm text-destructive" '{issues.password.join(" ")}'
						}
					}
					Button type=submit disabled={busy} '{data.invite?.reset ? m.reset_submit() : m.invite_submit()}'
				}
			}
		}
	}
</template>
