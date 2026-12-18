<script setup lang="ts">
import { createApi, messages, type Locale } from '@store/shared';

const props = defineProps<{ locale: Locale }>();
const t = computed(() => messages[props.locale]);
const form = reactive({ name: '', email: '', message: '' });
const status = ref<'idle' | 'sending' | 'sent' | 'failed'>('idle');

async function send() {
	status.value = 'sending';
	try {
		await createApi(usePublicCms()).sendContact({ ...form });
		status.value = 'sent';
		Object.assign(form, { name: '', email: '', message: '' });
	} catch {
		status.value = 'failed';
	}
}
</script>

<template>
	<form @submit.prevent="send">
		<div class="field">
			<label for="name">{{ t.contact.name }}</label>
			<input id="name" v-model="form.name" name="name" autocomplete="name" required maxlength="100" />
		</div>
		<div class="field">
			<label for="email">{{ t.contact.email }}</label>
			<input id="email" v-model="form.email" name="email" type="email" autocomplete="email" required />
		</div>
		<div class="field">
			<label for="message">{{ t.contact.message }}</label>
			<textarea id="message" v-model="form.message" name="message" required maxlength="4000"></textarea>
		</div>
		<button class="btn" type="submit" :disabled="status === 'sending'">{{ status === 'sending' ? t.contact.sending : t.contact.send }}</button>
		<p v-if="status === 'sent'" class="notice notice--ok" role="status">{{ t.contact.sent }}</p>
		<p v-if="status === 'failed'" class="notice notice--error" role="alert">{{ t.contact.error }}</p>
	</form>
</template>
