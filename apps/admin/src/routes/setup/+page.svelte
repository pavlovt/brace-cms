<script lang="ts">
	import CredentialsForm from '#lib/components/CredentialsForm.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();
</script>

<template lang="braceml">
	CredentialsForm title={m.setup_title()} intro={m.setup_intro()} submit={m.setup_submit()} autocomplete=new-password form={form}
</template>
