<script setup lang="ts">
import { href, messages } from '@store/shared';

const locale = useLocale();
const t = messages[locale];
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value!.siteName, alternates: sameIn('thanks'), title: t.thanks.title });
// the payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose
onMounted(() => useCart().clear());
</script>

<template>
	<SiteShell :locale="locale" :alternates="sameIn('thanks')">
		<div class="page container narrow">
			<h1>{{ t.thanks.title }}</h1>
			<p class="lead">{{ t.thanks.text }}</p>
			<p><NuxtLink class="btn" :to="href(locale, 'shop')">{{ t.thanks.back }}</NuxtLink></p>
		</div>
	</SiteShell>
</template>
