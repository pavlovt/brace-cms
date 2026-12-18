<script setup lang="ts">
import { messages } from '@store/shared';

const locale = useLocale();
const t = messages[locale];
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value!.siteName, alternates: sameIn('contact'), title: t.contact.title, description: t.contact.intro });
</script>

<template>
	<SiteShell :locale="locale" :alternates="sameIn('contact')" path="contact">
		<div class="page container narrow">
			<h1>{{ t.contact.title }}</h1>
			<p class="lead">{{ t.contact.intro }}</p>
			<ContactForm :locale="locale" />
		</div>
	</SiteShell>
</template>
