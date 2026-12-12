<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { fieldLabel, type Field } from '@brace-cms/schema';
	import { cellText } from '#lib/fields.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let confirming = $state(false);

	const nested = (value: unknown) => typeof value === 'object' && value !== null;
	/** The value as text; nested ones as indented JSON. */
	const shown = (field: Field, value: unknown) => (nested(value) && field.type !== 'tags' ? JSON.stringify(value, null, 2) : cellText(field, value));
</script>

<template lang="braceml">
	svelte:head > title '{data.form.label ?? data.form.slug} · {m.app_name()}'

	a href={localizeHref(resolve('/forms/[slug]', { slug: data.form.slug })) + data.back} class="text-sm text-muted-foreground hover:text-foreground" '{data.form.label ?? data.form.slug}'
	h1 class="mt-1 text-2xl font-semibold tracking-tight" '{data.submission.createdAt.slice(0, 16).replace("T", " ")} UTC'

	dl class="mt-6 grid max-w-3xl gap-4" {
		each data.form.fields as field (field.name) {
			div {
				dt class="text-sm text-muted-foreground" '{fieldLabel(field)}'
				dd class="mt-1 whitespace-pre-wrap break-words" dir=auto '{shown(field, data.submission[field.name])}'
			}
		}
	}

	div class="mt-8" {
		Button variant=destructive onclick={() => (confirming = true)} '{m.delete()}'
	}
	AlertDialog bind:open={confirming} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.forms_delete_title()}'
				AlertDialogDescription '{m.forms_delete_description()}'
			}
			form method=POST action="?/remove" use:enhance {
				input type=hidden name=back value={data.back.slice(1)}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive '{m.delete()}'
				}
			}
		}
	}
</template>
