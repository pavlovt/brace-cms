<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toggleMode } from 'mode-watcher';
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { deLocalizeHref, getLocale, locales, localizeHref } from '#lib/paraglide/runtime.js';
	import SiteDocs from './SiteDocs.svelte';

	let { guides, children }: { guides: { slug: string; title: string }[]; children: Snippet } = $props();

	const languageNames: Record<string, string> = { en: 'English', bg: 'Български' };
	let current = $derived(deLocalizeHref(page.url.pathname).replace(/\/$/, ''));
	const link = (path: string, label: string) => ({
		href: localizeHref(path),
		label,
		current: current === path.replace(/\/$/, ''),
	});
	let groups = $derived([
		{
			title: m.guides(),
			turns: true,
			links: guides.map((guide) => link(resolve('/docs/[[slug]]', { slug: guide.slug }), guide.title)),
		},
		{
			title: 'brace-cms',
			search: false,
			links: [link(resolve('/tour'), m.nav_tour()), { href: 'https://github.com/pavlovt/brace-cms', label: 'GitHub' }],
		},
	]);
	let languages = $derived(
		locales.map((locale) => ({
			code: locale,
			name: languageNames[locale] ?? locale,
			href: localizeHref(page.url.pathname, { locale }),
			current: locale === getLocale(),
		})),
	);
</script>

<template lang="braceml">
	SiteDocs project=brace-cms name=brace-cms groups={groups} languages={languages} themeLabel={m.toggle_theme()} onToggle={toggleMode} {
		@render children()
	}
</template>
