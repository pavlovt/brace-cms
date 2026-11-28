<script lang="ts">
	import CredentialsForm from '#lib/components/CredentialsForm.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<template lang="braceml">
	CredentialsForm title={m.login_title()} intro={m.login_intro()} submit={m.login()} autocomplete=current-password form={form}
</template>
