<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import Passkeys from '#lib/components/Passkeys.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	let twoFactor = $derived(data.twoFactor);
	let backupCodes = $derived(form && 'backupCodes' in form ? form.backupCodes : null);
	let message = $derived(form && 'message' in form ? form.message : null);

	const linked = (name: string) => data.identities.find((i) => i.provider === name);

	let dateFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }));

	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		toast.success(m.copied());
	}
</script>

<template lang="braceml">
	svelte:head > title '{m.account()} · {m.app_name()}'

	snippet codeInput() {
		div class="grid gap-2" {
			Label for="{id}-code" '{m.two_factor_code()}'
			Input id="{id}-code" name=code inputmode=numeric autocomplete=one-time-code required maxlength={12} dir=ltr class="max-w-48"
		}
	}

	snippet passwordInput() {
		div class="grid gap-2" {
			Label for="{id}-password" '{m.passkey_password()}'
			Input id="{id}-password" name=password type=password autocomplete=current-password class="max-w-64"
		}
	}

	div class="w-full max-w-2xl" {
		h1 class="text-2xl font-semibold tracking-tight" '{m.account()}'
		p class="mt-1 text-muted-foreground" '{data.user?.email}'

		if backupCodes {
			div role=status class="mt-6 rounded-md border border-primary/40 bg-primary/5 p-4" {
				p class="text-sm font-medium" '{m.backup_codes_title()}'
				p class="mt-1 text-sm text-muted-foreground" '{m.backup_codes_intro()}'
				ul class="my-3 grid grid-cols-2 gap-1 font-mono text-sm" dir=ltr {
					each backupCodes as code (code) {
						li '{code}'
					}
				}
				Button variant=outline size=sm onclick={() => copy(backupCodes.join('\n'))} {
					CopyIcon class="size-4"
					'{m.copy()}'
				}
			}
		}

		Card class="mt-6" {
			CardHeader > CardTitle > h2 class="text-base" '{m.two_factor_title()}'
			CardContent class="grid gap-4" {
				if twoFactor.required && !twoFactor.enabled {
					p role=alert class="text-sm font-medium" '{m.two_factor_required_notice()}'
				}
				if message {
					p role=alert class="text-sm text-destructive" '{message}'
				}

				if twoFactor.enabled {
					p class="text-sm" '{m.two_factor_on({ date: dateFormat.format(new Date(twoFactor.enabledAt!)) })}'
					p class="text-sm text-muted-foreground" '{m.two_factor_codes_left({ count: twoFactor.backupCodes })}'
					form method=POST class="grid gap-4" use:enhance {
						@render codeInput()
						@render passwordInput()
						div class="flex flex-wrap gap-2" {
							Button type=submit variant=outline formaction="?/codes" '{m.two_factor_new_codes()}'
							Button type=submit variant=destructive formaction="?/disable" '{m.two_factor_turn_off()}'
						}
					}
				} else if twoFactor.setup {
					p class="text-sm" '{m.two_factor_scan()}'
					if twoFactor.setup.qr {
						// the API's own SVG, built from the modules of the code and nothing else
						div role=img aria-label={m.two_factor_qr()} class="w-48 rounded-md bg-white p-1 [&>svg]:block [&>svg]:w-full" > @html twoFactor.setup.qr
					}
					div class="grid gap-1 text-sm" {
						span class="text-muted-foreground" '{m.two_factor_key()}'
						div class="flex items-center gap-2" {
							code class="break-all" dir=ltr '{twoFactor.setup.secret.match(/.{1,4}/g)?.join(" ")}'
							Button variant=ghost size=icon aria-label={m.copy()} onclick={() => copy(twoFactor.setup!.secret)} {
								CopyIcon class="size-4"
							}
						}
					}
					a href={twoFactor.setup.uri} class="text-sm underline" '{m.two_factor_open_app()}'
					form method=POST action="?/enable" class="grid gap-4" use:enhance {
						@render codeInput()
						@render passwordInput()
						Button type=submit class="w-fit" '{m.two_factor_turn_on()}'
					}
				} else {
					p class="text-sm text-muted-foreground" '{m.two_factor_off()}'
					form method=POST action="?/setup" use:enhance {
						Button type=submit '{m.two_factor_set_up()}'
					}
				}
			}
		}

		if data.passkeys {
			Passkeys
		}

		if data.providers.length {
			Card class="mt-6" {
				CardHeader > CardTitle > h2 class="text-base" '{m.providers_title()}'
				CardContent class="grid gap-3" {
					p class="text-sm text-muted-foreground" '{m.providers_intro()}'
					if page.url.searchParams.get('error') === 'link' {
						p class="text-sm text-destructive" role=alert '{m.provider_link_failed()}'
					}
					each data.providers as provider (provider.name) {
						form method=POST class="flex items-center justify-between gap-3" use:enhance {
							input type=hidden name=provider value="{provider.name}"
							span class="text-sm" '{provider.label}{linked(provider.name)?.email ? ` · ${linked(provider.name)?.email}` : ''}'
							if linked(provider.name) {
								Input name=password type=password autocomplete=current-password placeholder={m.passkey_password()} aria-label={m.passkey_password()} class="max-w-48"
								Button type=submit formaction="?/unlink" variant=outline size=sm '{m.provider_unlink()}'
							} else {
								Button type=submit formaction="?/link" variant=outline size=sm '{m.provider_link()}'
							}
						}
					}
				}
			}
		}

		if data.twoFactorSetup {
			form method=POST action="{localizeHref(resolve('/'))}?/logout" class="mt-4" {
				Button type=submit variant=link '{m.log_out()}'
			}
		}
	}
</template>
