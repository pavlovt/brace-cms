<script setup lang="ts">
import { $derived, $state } from '@re-runes/vue';
import { createApi, messages, type Locale } from '@store/shared';

const props = defineProps<{ locale: Locale }>();
const t = $derived(messages[props.locale]);
const form = $state({ name: '', email: '', message: '' });
let status = $state<'idle' | 'sending' | 'sent' | 'failed'>('idle');

async function send(event: Event) {
	event.preventDefault();
	status = 'sending';
	try {
		await createApi(usePublicCms()).sendContact({ ...form });
		status = 'sent';
		Object.assign(form, { name: '', email: '', message: '' });
	} catch {
		status = 'failed';
	}
}
</script>

<template lang="braceml">
	form onsubmit={send} {
		.field {
			label for=name '{t.contact.name}'
			input#name name=name autocomplete=name required maxlength=100 bind:value={form.name}
		}
		.field {
			label for=email '{t.contact.email}'
			input#email name=email type=email autocomplete=email required bind:value={form.email}
		}
		.field {
			label for=message '{t.contact.message}'
			textarea#message name=message required maxlength=4000 bind:value={form.message}
		}
		button.btn type=submit disabled={status === 'sending'} '{status === "sending" ? t.contact.sending : t.contact.send}'
		if status === 'sent' {
			p.notice.notice--ok role=status '{t.contact.sent}'
		}
		if status === 'failed' {
			p.notice.notice--error role=alert '{t.contact.error}'
		}
	}
</template>
