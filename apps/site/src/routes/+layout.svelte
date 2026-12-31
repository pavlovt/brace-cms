<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { ModeWatcher, toggleMode } from 'mode-watcher';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import SearchIcon from '@lucide/svelte/icons/search';
	import SunIcon from '@lucide/svelte/icons/sun';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { deLocalizeHref, getLocale, locales, localizeHref } from '#lib/paraglide/runtime.js';
	import favicon from '#lib/assets/favicon.svg';
	import './layout.css';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	const nav = [
		{ href: resolve('/docs'), label: m.nav_docs },
		{ href: resolve('/tour'), label: m.nav_tour },
	];
	const languageNames: Record<string, string> = { en: 'English', bg: 'Български' };

	let current = $derived(deLocalizeHref(page.url.pathname));
	// a guide describes itself with its intro
	let description = $derived(
		(page.data as { guide?: { intro?: string } | null }).guide?.intro
			?.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
			.replace(/[`*_]/g, '')
			.replace(/\s+/g, ' ') || m.site_description(),
	);
	let canonical = $derived(`https://pavlovt.github.io${page.url.pathname}`);
	const isCurrent = (href: string) => current === href || current.startsWith(href.replace(/\/?$/, '/'));
	// the documentation has the layout that the documentation of every project has, its own header too
	let documentation = $derived(isCurrent(resolve('/docs')) || isCurrent(resolve('/tour')));
	// The search over the documentation is the one of pavlovt.github.io, as on the documentation's pages.
	// It is added once the page is taken over, and opens on a click of the button marked data-site-search.
	onMount(() => {
		if (document.querySelector('script[data-docs-search]')) return;
		const script = document.createElement('script');
		script.src = 'https://pavlovt.github.io/search.js';
		script.dataset.docsSearch = '';
		document.head.append(script);
	});
</script>

<template lang="braceml">
	svelte:head {
		link rel=icon href={favicon}
		meta name=description content={description}
		link rel=canonical href={canonical}
	}

	ModeWatcher

	if documentation {
		@render children()
	} else {
	div class="flex min-h-dvh flex-col bg-background text-foreground" {
		header class="border-b" {
			nav class="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3" aria-label={m.nav_main()} {
				a href={localizeHref(resolve('/'))} class="font-semibold tracking-tight" 'brace-cms'
				each nav as item (item.href) {
					a(
						href={localizeHref(item.href)}
						class="text-sm text-muted-foreground hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
						aria-current={isCurrent(item.href) ? 'page' : undefined}
					) '{item.label()}'
				}
				a href=https://github.com/pavlovt/brace-cms class="text-sm text-muted-foreground hover:text-foreground" 'GitHub'
				div class="ms-auto flex items-center gap-1" {
					nav aria-label={m.language()} class="flex gap-1 text-sm" {
						each locales as locale (locale) {
							a(
								href={localizeHref(page.url.pathname, { locale })}
								hreflang={locale}
								lang={locale}
								class="rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground"
								aria-current={locale === getLocale()}
							) '{languageNames[locale]}'
						}
					}
					Button variant=ghost size=icon data-site-search aria-label={m.search()} title={m.search()} {
						SearchIcon class="size-4"
					}
					Button variant=ghost size=icon onclick={toggleMode} aria-label={m.toggle_theme()} {
						SunIcon class="size-4 dark:hidden"
						MoonIcon class="hidden size-4 dark:block"
					}
				}
			}
		}

		main class="flex flex-1 flex-col" {
			@render children()
		}

		footer class="border-t" {
			div class="mx-auto flex max-w-7xl flex-wrap gap-x-6 gap-y-2 px-4 py-6 text-sm text-muted-foreground" {
				span '{m.footer_license()}'
				a href=https://www.npmjs.com/package/brace-cms class="hover:text-foreground" 'npm'
				a href=https://github.com/pavlovt/brace-cms class="hover:text-foreground" 'GitHub'
				a href=https://pavlovt.github.io/braceml/ class="hover:text-foreground" '{m.footer_braceml()}'
				a href=https://pavlovt.github.io/ class="hover:text-foreground" 'pavlovt.github.io'
			}
		}
	}
	}
</template>
