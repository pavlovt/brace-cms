<script lang="ts">
	import { PUBLIC_SITE_URL } from '$app/env/public';
	import { page } from '$app/state';
	import { locales, pageTitle, type Locale } from '@store/shared';

	let {
		title,
		description,
		siteName,
		locale,
		alternates,
	}: {
		title?: string;
		description?: string;
		siteName: string;
		locale: Locale;
		/** The address of this page in each language; the same path with the other language when it is missing. */
		alternates?: Record<Locale, string>;
	} = $props();

	const path = (l: Locale) => alternates?.[l] ?? page.url.pathname.replace(/^\/[a-z]{2}/, `/${l}`);
	const absolute = (l: Locale) => PUBLIC_SITE_URL + path(l);
</script>

<template lang="braceml">
  svelte:head {
    title '{pageTitle(title, siteName)}'
    if description {
      meta name="description" content={description}
    }
    link rel="canonical" href={absolute(locale)}
    each locales as l (l) {
      link rel="alternate" hreflang={l} href={absolute(l)}
    }
    link rel="alternate" hreflang="x-default" href={absolute('en')}
  }
</template>
