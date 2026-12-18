<script lang="ts">
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import {
		Table,
		TableHeader,
		TableBody,
		TableRow,
		TableHead,
		TableCell,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import type { EnvironmentVariable } from './+page.server.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// where the checks are explained
	const docs =
		'https://github.com/pavlovt/brace-cms/blob/main/docs/guide/deployment.md#environment-status-in-the-admin-and-over-the-api';

	let environment = $derived(data.environment);
	// a variable that is required and not set is missing; one that is set and doesn't fit its type is invalid
	let missing = $derived(environment.variables.filter((v) => !v.valid && !v.set).length);
	let invalid = $derived(environment.variables.filter((v) => !v.valid && v.set).length);
	let flags = $derived(Object.entries(environment.settings.flags ?? {}));

	const flagText = (value: unknown) => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));
	const statusOf = (v: EnvironmentVariable) => (v.valid ? (v.set ? 'set' : 'unset') : v.set ? 'invalid' : 'missing');
</script>

<template lang="braceml">
	svelte:head > title '{m.configuration_environment()} · {m.configuration_title()} · {m.app_name()}'

	h2 class="text-lg font-semibold tracking-tight" '{m.configuration_environment()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.environment_intro()}'

	if missing + invalid > 0 {
		div role=alert class="mt-4 max-w-2xl rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm" {
			p class="font-medium" '{m.environment_problems({ missing, invalid })}'
			p class="mt-1 text-muted-foreground" '{m.environment_problems_hint()}'
		}
	} else {
		p role=status class="mt-4 max-w-2xl rounded-md border p-3 text-sm" '{m.environment_ok()}'
		p class="mt-2 max-w-2xl text-sm text-muted-foreground" '{m.environment_problems_hint()}'
	}

	dl class="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-sm" {
		div {
			dt class="text-muted-foreground" '{m.environment_version()}'
			dd class="font-mono" dir=ltr '{environment.version ?? m.environment_unknown()}'
		}
		div {
			dt class="text-muted-foreground" 'NODE_ENV'
			dd class="font-mono" dir=ltr '{environment.nodeEnv ?? m.environment_status_unset()}'
		}
	}

	a(
		href={docs}
		target=_blank
		rel="noreferrer noopener"
		class="mt-3 inline-flex items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline"
	) {
		span '{m.environment_docs()}'
		ExternalLinkIcon class="size-4"
	}

	section class="mt-8" aria-labelledby="environment-variables" {
		h3 id="environment-variables" class="text-base font-semibold" '{m.environment_variables()}'
		div class="mt-2 rounded-md border" {
			Table {
				TableHeader > TableRow {
					TableHead '{m.environment_col_name()}'
					TableHead '{m.environment_col_declared()}'
					TableHead '{m.environment_col_type()}'
					TableHead '{m.status()}'
					TableHead '{m.environment_col_value()}'
					TableHead '{m.environment_col_description()}'
				}
				TableBody {
					each environment.variables as variable (variable.name) {
						@const status = statusOf(variable)
						TableRow {
							TableCell class="align-top" {
								span class="font-mono text-sm font-medium break-all" dir=ltr '{variable.name}'
								div class="mt-1 flex flex-wrap gap-1" {
									if variable.required {
										Badge variant=outline '{m.environment_required()}'
									}
									if variable.secret {
										Badge variant=secondary '{m.environment_secret()}'
									}
								}
							}
							TableCell class="align-top text-sm text-muted-foreground" '{variable.source}'
							TableCell class="align-top font-mono text-xs text-muted-foreground" dir=ltr '{variable.type}'
							TableCell class="align-top" {
								if status === 'set' {
									Badge variant=secondary '{m.environment_status_set()}'
								} else if status === 'unset' {
									span class="text-sm text-muted-foreground" '{m.environment_status_unset()}'
								} else {
									Badge variant=destructive '{status === "missing" ? m.environment_status_missing() : m.environment_status_invalid()}'
									if variable.problem {
										p class="mt-1 max-w-xs text-xs text-muted-foreground" '{variable.problem}'
									}
								}
							}
							TableCell class="align-top" {
								if variable.secret {
									span class="text-sm text-muted-foreground" '{m.environment_hidden()}'
								} else if variable.set && variable.value !== undefined {
									span class="font-mono text-xs break-all" dir=ltr '{variable.value}'
								} else {
									span class="text-sm text-muted-foreground" aria-hidden={true} '—'
								}
							}
							TableCell class="align-top text-sm text-muted-foreground" '{variable.description ?? ""}'
						}
					}
				}
			}
		}
	}

	section class="mt-8" aria-labelledby="environment-config" {
		h3 id="environment-config" class="text-base font-semibold" '{m.environment_config()}'
		p class="mt-1 max-w-2xl text-sm text-muted-foreground" '{m.environment_config_hint()}'
		div class="mt-2 rounded-md border" {
			Table {
				TableHeader > TableRow {
					TableHead '{m.environment_col_path()}'
					TableHead '{m.status()}'
				}
				TableBody {
					each environment.config as value (value.path) {
						TableRow {
							TableCell {
								span class="font-mono text-sm break-all" dir=ltr '{value.path}'
								if value.secret {
									Badge class="ms-2" variant=secondary '{m.environment_secret()}'
								}
							}
							TableCell {
								if value.set {
									Badge variant=secondary '{m.environment_status_set()}'
								} else {
									Badge variant=destructive '{m.environment_status_missing()}'
								}
							}
						}
					} else {
						TableRow > TableCell colspan={2} class="h-16 text-center text-muted-foreground" '{m.environment_config_empty()}'
					}
				}
			}
		}
	}

	if flags.length > 0 {
		section class="mt-8" aria-labelledby="environment-settings" {
			h3 id="environment-settings" class="text-base font-semibold" '{m.environment_settings()}'
			p class="mt-1 max-w-2xl text-sm text-muted-foreground" '{m.environment_settings_flags()}'
			dl class="mt-2 grid max-w-2xl grid-cols-[auto_1fr] gap-x-6 gap-y-1 rounded-md border p-3 text-sm" {
				each flags as flag (flag[0]) {
					dt class="font-mono break-all" dir=ltr '{flag[0]}'
					dd class="font-mono break-all text-muted-foreground" dir=ltr '{flagText(flag[1])}'
				}
			}
		}
	}
</template>
