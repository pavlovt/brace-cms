<script lang="ts">
	import type { Permission } from '@brace-cms/schema';
	import { m } from '#lib/paraglide/messages.js';
	import type { ModuleInfo } from './+page.server';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const permissionText: Record<Exclude<Permission, 'network'>, () => string> = {
		'content:read': m.perm_content_read,
		'content:write': m.perm_content_write,
		'content:publish': m.perm_content_publish,
		'media:read': m.perm_media_read,
	};
	const accessText = { public: m.endpoint_public, rule: m.endpoint_rule, 'signed-in': m.endpoint_signed_in };

	function allowed(module: ModuleInfo) {
		if (!module.permissions) return [m.perm_all()];
		if (!module.permissions.length) return [m.perm_none()];
		return module.permissions.map((p) => (p === 'network' ? m.perm_network({ hosts: module.allowedHosts.join(', ') }) : permissionText[p]()));
	}
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_modules()} · {m.app_name()}'

	h1 class="text-2xl font-semibold tracking-tight" '{m.nav_modules()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.modules_intro()}'

	each data.modules as module (module.name) {
		section class="mt-6 max-w-3xl rounded-md border p-4" {
			h2 class="font-medium" '{module.name === null ? m.modules_config() : (module.label ?? module.name)}'
			if module.description {
				p class="mt-1 text-sm text-muted-foreground" '{module.description}'
			}
			h3 class="mt-3 text-sm font-medium" '{m.permissions_heading()}'
			ul class="mt-1 flex flex-wrap gap-2" {
				each allowed(module) as text (text) {
					li class="rounded-md border bg-muted/50 px-2 py-0.5 text-sm" '{text}'
				}
			}
			if module.hooks.length {
				h3 class="mt-3 text-sm font-medium" '{m.hooks_heading()}'
				ul class="mt-1 grid gap-2 text-sm" {
					each module.hooks as hook (hook.kind + hook.collections.join() + hook.name) {
						li {
							span class="font-mono" dir=ltr '{hook.name}'
							div class="text-muted-foreground" {
								span class="font-mono" dir=ltr '{hook.kind}: {hook.collections.join(", ")}'
								' · {m.priority()} {hook.priority} · {m.timeout_ms({ ms: hook.timeout })} · {m.on_error()}: {hook.onError === "abort" ? m.on_error_abort() : m.on_error_continue()}'
							}
						}
					}
				}
			}
			if module.endpoints.length {
				h3 class="mt-3 text-sm font-medium" '{m.endpoints_heading()}'
				ul class="mt-1 grid gap-1 text-sm" {
					each module.endpoints as endpoint (endpoint.method + endpoint.path) {
						li class="flex flex-wrap gap-2" {
							span class="font-mono" dir=ltr '{endpoint.method} {endpoint.path}'
							span class="text-muted-foreground" '{accessText[endpoint.access]()}'
						}
					}
				}
			}
		}
	} else {
		p class="mt-6 text-sm text-muted-foreground" '{m.no_modules()}'
	}
</template>
