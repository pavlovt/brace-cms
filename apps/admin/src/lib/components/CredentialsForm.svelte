<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { unanswered } from '#lib/unanswered.js';

	/** The email and password form of the login and first-run pages. */
	let {
		title,
		intro,
		submit,
		autocomplete,
		form,
		action,
	}: {
		title: string;
		intro: string;
		submit: string;
		autocomplete: 'current-password' | 'new-password';
		form: { email?: string; message?: string; issues?: Record<string, string[]> } | null;
		/** A named form action; the default one when left out. */
		action?: string;
	} = $props();

	const id = $props.id();
	let busy = $state(false);
	let down = $state(false);
	let issues = $derived(form?.issues ?? {});
</script>

<template lang="braceml">
	svelte:head > title '{title} · {m.app_name()}'

	Card class="w-full max-w-sm" {
		CardHeader {
			CardTitle > h1 class="text-xl" '{title}'
			CardDescription '{intro}'
		}
		CardContent {
			form(
				method=POST
				action={action}
				class="grid gap-4"
				use:enhance={() => {
					busy = true;
					down = false;
					return async ({ result, update }) => {
						busy = false;
						if (unanswered(result)) down = true;
						else await update({ reset: false });
					};
				}}
			) {
				if down {
					p role=alert class="text-sm text-destructive" '{m.server_unreachable()}'
				} else if form?.message {
					p role=alert class="text-sm text-destructive" '{form.message}'
				}
				div class="grid gap-2" {
					Label for="{id}-email" '{m.email()}'
					Input(
						id="{id}-email"
						name=email
						type=email
						autocomplete=username
						required
						value={form?.email ?? ''}
						aria-invalid={issues.email ? true : undefined}
						aria-describedby={issues.email ? `${id}-email-error` : undefined}
					)
					if issues.email {
						p id="{id}-email-error" class="text-sm text-destructive" '{issues.email.join(" ")}'
					}
				}
				div class="grid gap-2" {
					Label for="{id}-password" '{m.password()}'
					Input(
						id="{id}-password"
						name=password
						type=password
						autocomplete={autocomplete}
						required
						minlength={autocomplete === 'new-password' ? 8 : undefined}
						aria-invalid={issues.password ? true : undefined}
						aria-describedby={issues.password ? `${id}-password-error` : undefined}
					)
					if issues.password {
						p id="{id}-password-error" class="text-sm text-destructive" '{issues.password.join(" ")}'
					}
				}
				Button type=submit disabled={busy} '{busy ? m.logging_in() : submit}'
			}
		}
	}
</template>
