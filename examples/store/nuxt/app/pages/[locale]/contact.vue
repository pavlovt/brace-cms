<script setup lang="ts">
import { messages } from '@store/shared';

const locale = useLocale();
const t = messages[locale];
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value!.siteName, alternates: sameIn('contact'), title: t.contact.title, description: t.contact.intro });
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={sameIn('contact')} path=contact {
		.page.container.narrow {
			h1 '{t.contact.title}'
			p.lead '{t.contact.intro}'
			ContactForm locale={locale}
		}
	}
</template>
