<script setup lang="ts">
import { href, messages } from '@store/shared';
import { cart } from '~/lib/cart.rune';

const locale = useLocale();
const t = messages[locale];
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value!.siteName, alternates: sameIn('thanks'), title: t.thanks.title });
// the payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose
onMounted(() => cart.clear());
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={sameIn('thanks')} {
		.page.container.narrow {
			h1 '{t.thanks.title}'
			p.lead '{t.thanks.text}'
			p > NuxtLink.btn to={href(locale, 'shop')} '{t.thanks.back}'
		}
	}
</template>
