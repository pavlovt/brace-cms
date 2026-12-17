<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';

	/**
	 * "Sign in with a passkey": the browser offers the passkeys it has for this site. With `second` it answers the code
	 * step of two-factor login instead, with a passkey of the person who gave the password.
	 */
	let { second = false }: { second?: boolean } = $props();
	const base = $derived(second ? '/auth-api/passkey/second' : '/auth-api/passkey');
	let problem = $state('');
	let busy = $state(false);

	async function signIn() {
		problem = '';
		busy = true;
		try {
			const start = await fetch(`${base}/options`, { method: 'POST' });
			if (!start.ok) throw new Error(`HTTP ${start.status}`);
			const options = await start.json();
			const credential = (await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) })) as PublicKeyCredential | null;
			if (!credential) return;
			const res = await fetch(second ? base : `${base}/login`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ response: credential.toJSON() }),
			});
			if (res.ok) location.href = localizeHref('/');
			else problem = m.passkey_failed();
		} catch {
			// cancelled, or no passkey
			problem = m.passkey_failed();
		} finally {
			busy = false;
		}
	}
</script>

<template lang="braceml">
	if problem {
		p role=alert class="text-sm text-destructive" '{problem}'
	}
	Button type=button variant=outline disabled={busy} onclick={signIn} '{second ? m.passkey_second() : m.passkey_sign_in()}'
</template>
