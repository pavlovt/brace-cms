<script setup lang="ts">
import { messages } from '@store/shared';

const locale = useLocale();
const t = messages[locale];
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value!.siteName, alternates: sameIn('cart'), title: t.cart.title });
</script>

<template>
	<SiteShell :locale="locale" :alternates="sameIn('cart')" path="cart">
		<div class="page container">
			<h1>{{ t.cart.title }}</h1>
			<CartView :locale="locale" />
		</div>
	</SiteShell>
</template>
