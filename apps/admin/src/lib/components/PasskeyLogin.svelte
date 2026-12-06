<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';

	/** "Sign in with a passkey": the browser offers the passkeys it has for this site. */
	let problem = $state('');
	let busy = $state(false);

	async function signIn() {
		problem = '';
		busy = true;
		try {
			const options = await (await fetch('/auth-api/passkey/options', { method: 'POST' })).json();
			const credential = (await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) })) as PublicKeyCredential | null;
			if (!credential) return;
			const res = await fetch('/auth-api/passkey/login', {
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
	Button type=button variant=outline disabled={busy} onclick={signIn} '{m.passkey_sign_in()}'
</template>
