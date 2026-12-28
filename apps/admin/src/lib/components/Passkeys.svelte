<script lang="ts">
	import { ToriokiError } from 'torioki';
	import { query } from 'torioki/svelte';
	import { useClient } from 'torioki/sveltekit';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { whose } from '#lib/client.js';
	import { m } from '#lib/paraglide/messages.js';

	/** The account page's passkeys: add one, name it, remove it. */
	type Passkey = { credential_id: string; name: string; created_at: string };
	const api = useClient();
	// offline: the list stays as it was
	const kept = query<Passkey[]>(api, () => ({ url: '/auth-api/passkeys', cache: whose() }));
	let passkeys = $derived(kept.current ?? []);
	let name = $state('');
	let password = $state('');
	let problem = $state('');
	let busy = $state(false);

	async function add() {
		problem = '';
		busy = true;
		try {
			// a challenge to sign, which changes nothing that is kept
			const options = await api.post<PublicKeyCredentialCreationOptionsJSON>('/auth-api/passkeys/options', undefined, {
				invalidates: false,
			});
			const credential = (await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) })) as PublicKeyCredential | null;
			if (!credential) return;
			// the write drops the list, which is then fetched again
			await api.post('/auth-api/passkeys', { response: credential.toJSON(), name, password }).catch((error: unknown) => {
				if (error instanceof ToriokiError && error.status === 403) problem = m.passkey_sign_in_again();
				else throw error;
			});
			if (!problem) {
				name = '';
				password = '';
			}
		} catch (error) {
			problem = refusal(error);
		} finally {
			busy = false;
		}
	}

	/** What to tell about a refused call: a wrong password, a lockout, or a failure. */
	function refusal(error: unknown) {
		if (!(error instanceof ToriokiError) || error.kind !== 'http') return m.passkey_failed();
		const body = (error.data ?? {}) as { error?: string; retryAfter?: number };
		if (error.status === 401 && body.error === 'invalid_credentials') return m.passkey_wrong_password();
		if (error.status === 403) return m.sign_in_again();
		if (error.status === 429) return m.login_locked({ minutes: Math.ceil(Number(body.retryAfter) / 60) });
		return m.passkey_failed();
	}

	async function remove(id: string) {
		problem = '';
		busy = true;
		try {
			await api.delete(`/auth-api/passkeys/${encodeURIComponent(id)}`, { body: { password } });
			password = '';
		} catch (error) {
			problem = refusal(error);
			// it may be gone already
			void kept.refetch();
		} finally {
			busy = false;
		}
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
							Button type=button variant=ghost size=sm disabled={busy} onclick={() => remove(passkey.credential_id)} '{m.passkey_remove()}'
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
