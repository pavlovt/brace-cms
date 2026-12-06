<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { m } from '#lib/paraglide/messages.js';

	/** The account page's passkeys: add one, name it, remove it. */
	type Passkey = { credential_id: string; name: string; created_at: string };
	let passkeys = $state<Passkey[]>([]);
	let name = $state('');
	let password = $state('');
	let problem = $state('');
	let busy = $state(false);

	const load = async () => {
		const res = await fetch('/auth-api/passkeys');
		if (res.ok) passkeys = await res.json();
	};
	onMount(load);

	async function add() {
		problem = '';
		busy = true;
		try {
			const options = await (await fetch('/auth-api/passkeys/options', { method: 'POST' })).json();
			const credential = (await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) })) as PublicKeyCredential | null;
			if (!credential) return;
			const res = await fetch('/auth-api/passkeys', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ response: credential.toJSON(), name, password }),
			});
			if (res.status === 401) problem = m.passkey_wrong_password();
			else if (res.status === 403) problem = m.passkey_sign_in_again();
			else if (!res.ok) problem = m.passkey_failed();
			else {
				name = '';
				password = '';
			}
			await load();
		} catch {
			problem = m.passkey_failed();
		} finally {
			busy = false;
		}
	}

	async function remove(id: string) {
		await fetch(`/auth-api/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
		await load();
	}
</script>

<template lang="braceml">
	Card class="mt-6" {
		CardHeader > CardTitle > h2 class="text-lg" '{m.passkeys_title()}'
		CardContent class="grid gap-4" {
			p class="text-sm text-muted-foreground" '{m.passkeys_intro()}'
			if problem {
				p role=alert class="text-sm text-destructive" '{problem}'
			}
			if passkeys.length {
				ul class="grid gap-2" {
					each passkeys as passkey (passkey.credential_id) {
						li class="flex items-center justify-between gap-2 text-sm" {
							span '{passkey.name}'
							Button type=button variant=ghost size=sm onclick={() => remove(passkey.credential_id)} '{m.passkey_remove()}'
						}
					}
				}
			}
			Input type=password bind:value={password} placeholder={m.passkey_password()} aria-label={m.passkey_password()} autocomplete=current-password
			div class="flex gap-2" {
				Input bind:value={name} placeholder={m.passkey_name()} aria-label={m.passkey_name()} maxlength={60}
				Button type=button disabled={busy} onclick={add} '{m.passkey_add()}'
			}
		}
	}
</template>
