<script lang="ts">
	import { messages } from '@store/shared';
	import Seo from '#lib/components/Seo.svelte';
	import { browserApi } from '#lib/cms.js';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);

	let name = $state('');
	let email = $state('');
	let message = $state('');
	let status = $state<'idle' | 'sending' | 'sent' | 'failed'>('idle');

	async function send(event: SubmitEvent) {
		event.preventDefault();
		status = 'sending';
		try {
			await browserApi().sendContact({ name, email, message });
			status = 'sent';
			name = email = message = '';
		} catch {
			status = 'failed';
		}
	}
</script>

<template lang="braceml">
  Seo(
    title={t.contact.title}
    description={t.contact.intro}
    siteName={data.settings.siteName}
    locale={locale}
  )
  div class="page container narrow" {
    h1 '{t.contact.title}'
    p class="lead" '{t.contact.intro}'
    form onsubmit={send} {
      div class="field" {
        label for="name" '{t.contact.name}'
        input id="name" name="name" autocomplete="name" required maxlength="100" bind:value={name}
      }
      div class="field" {
        label for="email" '{t.contact.email}'
        input id="email" name="email" type="email" autocomplete="email" required bind:value={email}
      }
      div class="field" {
        label for="message" '{t.contact.message}'
        textarea id="message" name="message" required maxlength="4000" bind:value={message}
      }
      button(
        class="btn"
        type="submit"
        disabled={status === 'sending'}
      ) "{status === 'sending' ? t.contact.sending : t.contact.send}"
      if status === 'sent' {
        p class="notice notice--ok" role="status" '{t.contact.sent}'
      }
      if status === 'failed' {
        p class="notice notice--error" role="alert" '{t.contact.error}'
      }
    }
  }
</template>
