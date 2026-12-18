<script setup lang="ts">
import { defaultLocale, href, isLocale, messages } from '@store/shared';
import type { NuxtError } from '#app';

const props = defineProps<{ error: NuxtError }>();
// an error page gets no params: the language is the first part of the address that was asked for
const first = useRoute().path.split('/')[1];
const locale = isLocale(first) ? first : defaultLocale;
const t = messages[locale];
const notFound = props.error.statusCode === 404;
const { data: settings } = await useAsyncData(`settings:${locale}`, () => useCms().settings(locale));
useSeo({ locale, siteName: settings.value?.siteName ?? '', alternates: sameIn(''), title: notFound ? t.notFound.title : t.error.title });
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={sameIn('')} {
		.page.container {
			h1 '{notFound ? t.notFound.title : t.error.title}'
			p '{notFound ? t.notFound.text : t.error.text}'
			p > a.btn href={href(locale)} '{t.notFound.home}'
		}
	}
</template>
