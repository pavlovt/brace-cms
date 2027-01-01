<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { pageClient } from 'getby.js/sveltekit';
	import { ModeWatcher, toggleMode } from 'mode-watcher';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import SunIcon from '@lucide/svelte/icons/sun';
	import DatabaseIcon from '@lucide/svelte/icons/database';
	import LayoutDashboardIcon from '@lucide/svelte/icons/layout-dashboard';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import ImagesIcon from '@lucide/svelte/icons/images';
	import ArchiveRestoreIcon from '@lucide/svelte/icons/archive-restore';
	import PackageIcon from '@lucide/svelte/icons/package';
	import CornerUpRightIcon from '@lucide/svelte/icons/corner-up-right';
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import UsersIcon from '@lucide/svelte/icons/users';
	import UserCheckIcon from '@lucide/svelte/icons/user-check';
	import ScrollTextIcon from '@lucide/svelte/icons/scroll-text';
	import ZapIcon from '@lucide/svelte/icons/zap';
	import WebhookIcon from '@lucide/svelte/icons/webhook';
	import PuzzleIcon from '@lucide/svelte/icons/puzzle';
	import BlocksIcon from '@lucide/svelte/icons/blocks';
	import InboxIcon from '@lucide/svelte/icons/inbox';
	import SlidersHorizontalIcon from '@lucide/svelte/icons/sliders-horizontal';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import LinkIcon from '@lucide/svelte/icons/link';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import UserRoundIcon from '@lucide/svelte/icons/user-round';
	import { collectionLabel, linkLabel } from '@brace-cms/schema';
	import { http } from '#lib/client.js';
	import { collectionPath } from '#lib/fields.js';
	import { tabsFor } from '#lib/configuration.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		SidebarProvider,
		Sidebar,
		SidebarHeader,
		SidebarContent,
		SidebarGroup,
		SidebarGroupLabel,
		SidebarGroupContent,
		SidebarMenu,
		SidebarMenuItem,
		SidebarMenuButton,
		SidebarInset,
		SidebarTrigger,
	} from '#lib/components/ui/sidebar/index.js';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { deLocalizeHref, getLocale, locales, localizeHref } from '#lib/paraglide/runtime.js';
	import favicon from '#lib/assets/favicon.svg';
	import './layout.css';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
	// the client that the components read with: in the browser the one of the module, on the server one of this render
	pageClient(http, untrack(() => page.url));

	const languageNames: Record<string, string> = { en: 'English', bg: 'Български', ar: 'العربية' };

	let path = $derived(deLocalizeHref(page.url.pathname));
	// after switching site: the same page, or the list when it is one entry, as another site doesn't have that entry
	let back = $derived.by(() => {
		const parts = path.split('/').filter(Boolean);
		return localizeHref(parts.length > 1 && parts[0] !== 'media' ? '/' + parts[0] : path);
	});
	// the Configuration section is for roles that may use at least one of its tabs
	// the collections brace-cms keeps for itself, such as the flags, have their own pages
	let content = $derived(data.collections.filter((collection) => !collection.system));
	let configurable = $derived(tabsFor(data.permissions, data.ai).length > 0);
	const isActive = (href: string) => path === href || path.startsWith(href + '/');
</script>

<template lang="braceml">
	svelte:head {
		link rel=icon href={favicon}
		title '{m.app_name()}'
	}

	ModeWatcher
	Toaster

	snippet languages() {
		nav aria-label={m.language()} class="flex gap-1 text-sm" {
			each locales as locale (locale) {
				a(
					href={localizeHref(page.url.pathname, { locale })}
					hreflang={locale}
					lang={locale}
					data-sveltekit-reload
					class="rounded px-1.5 py-1 text-muted-foreground hover:text-foreground md:px-2 aria-[current=true]:bg-muted aria-[current=true]:text-foreground"
					aria-current={locale === getLocale()}
				) '{languageNames[locale]}'
			}
		}
	}

	snippet configurationItem() {
		SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/configuration'))} {
			snippet child({ props }) {
				a href={localizeHref(resolve('/configuration'))} {...props} {
					SlidersHorizontalIcon
					span '{m.nav_configuration()}'
				}
			}
		}
	}

	snippet apiAlert(message: string) {
		p role=alert class="rounded-md border border-destructive/50 bg-destructive/10 p-4 text-sm text-destructive" '{message}'
	}

	if !data.user || data.twoFactorSetup {
		div class="flex min-h-svh flex-col" {
			header class="flex justify-end p-4" {
				@render languages()
			}
			main class="flex flex-1 items-start justify-center px-4 pt-[10vh]" {
				if data.apiError {
					@render apiAlert(data.apiError)
				} else {
					@render children()
				}
			}
		}
	} else {
		SidebarProvider {
			Sidebar {
				SidebarHeader {
					a href={localizeHref(resolve('/'))} class="flex items-center gap-2 px-2 py-1.5 font-semibold tracking-tight" {
						DatabaseIcon class="size-4"
						span '{m.app_name()}'
					}
				}
				SidebarContent {
					SidebarGroup {
						SidebarGroupContent > SidebarMenu {
							SidebarMenuItem > SidebarMenuButton isActive={path === resolve('/')} {
								snippet child({ props }) {
									a href={localizeHref(resolve('/'))} {...props} {
										LayoutDashboardIcon
										span '{m.nav_dashboard()}'
									}
								}
							}
							SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/media'))} {
								snippet child({ props }) {
									a href={localizeHref(resolve('/media'))} {...props} {
										ImagesIcon
										span '{m.nav_media()}'
									}
								}
							}
							if data.permissions?.releases {
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/releases'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/releases'))} {...props} {
											PackageIcon
											span '{m.nav_releases()}'
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/redirects'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/redirects'))} {...props} {
											CornerUpRightIcon
											span '{m.nav_redirects()}'
										}
									}
								}
							}
							if data.hasForms {
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/forms'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/forms'))} {...props} {
											InboxIcon
											span '{m.nav_forms()}'
										}
									}
								}
							}
							SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/trash'))} {
								snippet child({ props }) {
									a href={localizeHref(resolve('/trash'))} {...props} {
										ArchiveRestoreIcon
										span '{m.nav_trash()}'
									}
								}
							}
						}
					}
					SidebarGroup {
						SidebarGroupLabel '{m.nav_collections()}'
						SidebarGroupContent > SidebarMenu {
							each content as collection (collection.slug) {
								@const href = collectionPath(collection)
								SidebarMenuItem > SidebarMenuButton isActive={isActive(href)} {
									snippet child({ props }) {
										a href={localizeHref(href)} {...props} {
											span '{collectionLabel(collection)}'
											if collection.shared && data.sites.length > 1 {
												span class="ms-auto rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground" '{m.shared_badge()}'
											}
										}
									}
								}
							}
						}
					}
					if data.links.length {
						SidebarGroup {
							SidebarGroupLabel '{m.nav_links()}'
							SidebarGroupContent > SidebarMenu {
								each data.links as link (link) {
									SidebarMenuItem > SidebarMenuButton {
										snippet child({ props }) {
											// the address is the company's, not a page of the admin: the router must not take it
											a(
												href={link.url}
												target={link.newTab ? '_blank' : undefined}
												rel={link.newTab ? 'noopener noreferrer' : undefined}
												data-sveltekit-reload
												{...props}
											) {
												if link.newTab {
													ExternalLinkIcon
												} else {
													LinkIcon
												}
												span '{linkLabel(link.label, getLocale())}'
												if link.newTab {
													span class=sr-only '{m.opens_new_tab()}'
												}
											}
										}
									}
								}
							}
						}
					}
					if data.permissions?.admin {
						SidebarGroup {
							SidebarGroupLabel '{m.nav_settings()}'
							SidebarGroupContent > SidebarMenu {
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/users'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/users'))} {...props} {
											UsersIcon
											span '{m.nav_users()}'
										}
									}
								}
								if data.visitors {
									SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/visitors'))} {
										snippet child({ props }) {
											a href={localizeHref(resolve('/visitors'))} {...props} {
												UserCheckIcon
												span '{m.nav_visitors()}'
											}
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/keys'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/keys'))} {...props} {
											KeyRoundIcon
											span '{m.nav_api_keys()}'
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/webhooks'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/webhooks'))} {...props} {
											WebhookIcon
											span '{m.nav_webhooks()}'
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/automations'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/automations'))} {...props} {
											ZapIcon
											span '{m.nav_automations()}'
										}
									}
								}
								if data.builder {
									SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/builder'))} {
										snippet child({ props }) {
											a href={localizeHref(resolve('/builder'))} {...props} {
												BlocksIcon
												span '{m.nav_builder()}'
											}
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/modules'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/modules'))} {...props} {
											PuzzleIcon
											span '{m.nav_modules()}'
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/audit'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/audit'))} {...props} {
											ScrollTextIcon
											span '{m.nav_audit()}'
										}
									}
								}
								SidebarMenuItem > SidebarMenuButton isActive={isActive(resolve('/backups'))} {
									snippet child({ props }) {
										a href={localizeHref(resolve('/backups'))} {...props} {
											ArchiveIcon
											span '{m.nav_backups()}'
										}
									}
								}
								if configurable {
									@render configurationItem()
								}
							}
						}
					} else if configurable {
						SidebarGroup {
							SidebarGroupLabel '{m.nav_settings()}'
							SidebarGroupContent > SidebarMenu {
								@render configurationItem()
							}
						}
					}
				}
			}

			SidebarInset {
				header class="flex min-h-12 flex-wrap items-center gap-x-1 border-b px-2 py-1 md:gap-x-2 md:px-4" {
					SidebarTrigger aria-label={m.toggle_sidebar()}
					if data.sites.length > 1 {
						form method=POST action={resolve('/site')} class="flex items-center gap-1" aria-label={m.site_switcher()} {
							input type=hidden name=back value={back}
							each data.sites as site (site.name) {
								Button(
									type=submit
									name=site
									value={site.name}
									variant={site.name === data.site ? 'secondary' : 'ghost'}
									size=sm
									aria-pressed={site.name === data.site}
								) '{site.label ?? site.name}'
							}
						}
					}
					div class="ms-auto flex items-center gap-1" {
						@render languages()
						Button variant=ghost size=icon onclick={toggleMode} aria-label={m.toggle_theme()} {
							SunIcon class="size-4 dark:hidden"
							MoonIcon class="hidden size-4 dark:block"
						}
						if !data.outside {
							Button href={localizeHref(resolve('/account'))} variant=ghost size=icon aria-label={m.account()} title={m.account()} {
								UserRoundIcon class="size-4"
							}
							form method=POST action="{localizeHref(resolve('/'))}?/logout" {
								Button type=submit variant=ghost size=icon aria-label={m.log_out()} title="{m.log_out()} ({data.user.email})" {
									LogOutIcon class="size-4 rtl:rotate-180"
								}
							}
						}
					}
				}
				div class="flex-1 p-4 md:p-6" {
					if data.apiError {
						@render apiAlert(data.apiError)
					} else {
						@render children()
					}
				}
			}
		}
	}
</template>
