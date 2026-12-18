<script setup lang="ts">
import { messages } from '@store/shared';

const locale = useLocale();
const t = messages[locale];
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value!.siteName, alternates: sameIn('cart'), title: t.cart.title });
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={sameIn('cart')} path=cart {
		.page.container {
			h1 '{t.cart.title}'
			CartView locale={locale}
		}
	}
</template>
