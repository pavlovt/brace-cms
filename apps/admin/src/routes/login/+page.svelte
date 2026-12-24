<script lang="ts">
	import { enhance } from '$app/forms';
	import CredentialsForm from '#lib/components/CredentialsForm.svelte';
	import PasskeyLogin from '#lib/components/PasskeyLogin.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { keepForm } from '#lib/unanswered.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	// the last submit of the code step, and of the form for a link by email, got no answer
	let codeDown = $state(false);
	let linkDown = $state(false);
</script>

<template lang="braceml">
	if !data.passwordLogin {
		Card class="w-full max-w-sm" {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.login_title()}'
				CardDescription '{m.login_outside()}'
			}
		}
	} else if data.codeStep {
		Card class="w-full max-w-sm" {
			CardHeader {
				CardTitle > h1 class="text-xl" '{m.login_code_title()}'
				CardDescription '{m.login_code_intro()}'
			}
			CardContent class="grid gap-2" {
				form method=POST action="?/code" class="grid gap-4" use:enhance={keepForm((down) => (codeDown = down))} {
					if codeDown {
						p role=alert class="text-sm text-destructive" '{m.server_unreachable()}'
					} else if form && 'message' in form {
						p role=alert class="text-sm text-destructive" '{form.message}'
					}
					div class="grid gap-2" {
						Label for="{id}-code" '{m.two_factor_code()}'
						Input id="{id}-code" name=code inputmode=numeric autocomplete=one-time-code required maxlength={12} dir=ltr
					}
					Button type=submit '{m.login()}'
				}
				if data.passkeys {
					PasskeyLogin second
				}
				form method=POST action="?/restart" class="text-center" use:enhance={keepForm((down) => (codeDown = down))} {
					Button type=submit variant=link '{m.login_start_over()}'
				}
			}
		}
	} else {
		div class="grid w-full max-w-sm gap-4" {
			CredentialsForm(
				action="?/password"
				title={m.login_title()}
				intro={m.login_intro()}
				submit={m.login()}
				autocomplete=current-password
				form={form}
			)
			if data.problem {
				p role=alert class="text-sm text-destructive" '{data.problem}'
			}
			if data.passkeys {
				PasskeyLogin
			}
			if data.providers.length {
				div class="grid gap-2" {
					each data.providers as provider (provider.name) {
						Button href="/login/oauth/{provider.name}" variant=outline data-sveltekit-reload '{m.login_with({ provider: provider.label })}'
					}
				}
			}
			if data.passwordReset {
				Card > CardContent class="grid gap-3" {
					form method=POST class="grid gap-3" use:enhance={keepForm((down) => (linkDown = down), { reset: false })} {
						p class="text-sm text-muted-foreground" '{m.link_forgot()}'
						if linkDown {
							p role=alert class="text-sm text-destructive" '{m.server_unreachable()}'
						} else if form && 'linkMessage' in form {
							p role=status class="text-sm" '{form.linkMessage}'
						}
						Label for="{id}-link-email" class="sr-only" '{m.link_email()}'
						Input id="{id}-link-email" name=email type=email autocomplete=email required placeholder={m.link_email()}
						Button type=submit formaction="?/reset" variant=outline '{m.link_reset_button()}'
						if data.magicLinks {
							Button type=submit formaction="?/link" variant=outline '{m.link_magic_button()}'
						}
					}
				}
			}
		}
	}
</template>
