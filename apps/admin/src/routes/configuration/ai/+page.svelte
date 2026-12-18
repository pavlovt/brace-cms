<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const id = $props.id();
	// where the config is explained
	const docs = 'https://github.com/pavlovt/brace-cms/blob/main/docs/guide/ai.md';

	let ai = $derived(data.ai);
	let busy = $state(false);
	let bad = $derived<string[]>(form && 'bad' in form ? (form.bad as string[]) : []);
	// only the host of the base URL: it may hold a path, a port or a user name that is nobody's business here
	let host = $derived.by(() => {
		if (!ai.baseUrl) return null;
		try {
			return new URL(ai.baseUrl).host;
		} catch {
			return null;
		}
	});

	const limitRows = $derived([
		{ name: 'perMinute' as const, label: m.ai_per_minute() },
		{ name: 'perDay' as const, label: m.ai_per_day() },
	]);
	const range = (name: 'perMinute' | 'perDay') => m.ai_config_range({ min: ai.limits.bounds[name].min, max: ai.limits.bounds[name].max });
	const keyed = $derived(JSON.stringify(ai.limits.stored));
	// the names the config gives them
	const roleNames = $derived(ai.roles.join(', '));
</script>

<template lang="braceml">
	svelte:head > title '{m.configuration_ai()} · {m.configuration_title()} · {m.app_name()}'

	h2 class="text-lg font-semibold tracking-tight" '{m.configuration_ai()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.ai_config_intro()}'

	dl class="mt-4 grid max-w-2xl gap-x-8 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]" {
		dt class="text-muted-foreground" '{m.ai_config_provider()}'
		dd class="font-mono" dir=ltr '{ai.provider}'
		dt class="text-muted-foreground" '{m.ai_config_model()}'
		dd class="font-mono" dir=ltr '{ai.model}'
		dt class="text-muted-foreground" '{m.ai_config_base_url()}'
		dd {
			if host {
				span class="font-mono" dir=ltr '{host}'
			} else {
				span class="text-muted-foreground" '{m.ai_config_base_url_default()}'
			}
		}
		dt class="text-muted-foreground" '{m.ai_config_key()}'
		dd class="flex flex-wrap items-center gap-2" {
			if ai.apiKeyEnv {
				span class="font-mono" dir=ltr '{ai.apiKeyEnv}'
				if ai.keySet {
					Badge variant=secondary '{m.ai_config_key_set()}'
				} else {
					Badge variant=destructive '{m.ai_config_key_missing()}'
				}
			} else {
				span class="text-muted-foreground" '{m.ai_config_key_none()}'
			}
		}
		dt class="text-muted-foreground" '{m.ai_config_roles()}'
		dd class="font-mono" dir=ltr '{roleNames}'
	}

	h3 class="mt-8 text-base font-semibold" '{m.ai_config_limits()}'
	p class="mt-1 max-w-2xl text-sm text-muted-foreground" '{m.ai_config_limits_hint()}'
	div class="mt-3 max-w-2xl rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.ai_config_limit()}'
				TableHead '{m.ai_limits_config()}'
				TableHead '{m.ai_limits_stored()}'
				TableHead '{m.ai_limits_effective()}'
			}
			TableBody {
				each limitRows as row (row.name) {
					TableRow {
						TableCell class="font-medium" '{row.label}'
						TableCell class="text-muted-foreground" '{ai.limits.config[row.name]}'
						TableCell class="text-muted-foreground" '{ai.limits.stored[row.name] ?? "–"}'
						TableCell '{ai.limits.effective[row.name]}'
					}
				}
			}
		}
	}

	key keyed {
		form(
			method=POST
			action="?/save"
			class="mt-6 grid max-w-2xl gap-4"
			novalidate
			use:enhance={() => {
				busy = true;
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'success') toast.success(result.data?.reset ? m.ai_config_reset_done() : m.ai_config_saved());
					else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.ai_config_failed()));
					else toast.error(m.ai_config_failed());
					await update({ reset: false });
				};
			}}
		) {
			h3 class="text-base font-semibold" '{m.ai_config_defaults()}'
			p class="text-sm text-muted-foreground" '{m.ai_config_defaults_hint()}'
			div class="flex flex-wrap gap-4" {
				each limitRows as row (row.name) {
					div class="grid gap-2" {
						Label for="{id}-{row.name}" '{row.label}'
						Input(
							id="{id}-{row.name}"
							name={row.name}
							type=number
							inputmode=numeric
							min={ai.limits.bounds[row.name].min}
							max={ai.limits.bounds[row.name].max}
							step={1}
							placeholder={String(ai.limits.config[row.name])}
							value={ai.limits.stored[row.name] ?? ""}
							class="w-40"
							dir=ltr
							aria-invalid={bad.includes(row.name) ? true : undefined}
							aria-describedby="{id}-{row.name}-hint"
						)
						p id="{id}-{row.name}-hint" class="text-xs text-muted-foreground data-[bad=true]:text-destructive" data-bad={bad.includes(row.name)} '{range(row.name)}'
					}
				}
			}
			div class="flex flex-wrap gap-2" {
				Button type=submit disabled={busy} '{m.save()}'
				Button(
					type=submit
					variant=outline
					formaction="?/reset"
					formnovalidate
					disabled={busy || (ai.limits.stored.perMinute === undefined && ai.limits.stored.perDay === undefined)}
				) '{m.ai_config_reset()}'
			}
		}
	}

	a href={docs} class="mt-6 inline-block text-sm underline underline-offset-4 hover:text-foreground" target=_blank rel="noreferrer" '{m.ai_config_docs()}'
</template>
