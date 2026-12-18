<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { untrack } from 'svelte';
	import type { SubmitFunction } from '$app/forms';
	import SchemaFields from '#lib/components/SchemaFields.svelte';
	import type { FieldDraft, Preview } from '#lib/builder.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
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
	import UnsavedGuard from '#lib/components/UnsavedGuard.svelte';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	type Draft = Record<string, unknown> & { slug: string; labels?: { singular?: string; plural?: string }; useAsTitle?: string; fields: FieldDraft[] };

	let { data }: PageProps = $props();
	const id = $props.id();
	const select = 'h-9 rounded-md border bg-background px-3 text-sm';

	// the draft is made once: a reload of the data mustn't undo what is being typed
	const { isNew, start } = untrack(() => {
		const found = data.model.collections.find((c) => c.slug === data.slug);
		const start = found
			? (JSON.parse(JSON.stringify(found)) as Draft)
			: ({ slug: '', useAsTitle: 'title', fields: [{ name: 'title', type: 'text' }] } as Draft);
		return { isNew: !found, start };
	});
	let draft = $state(start);
	// the draft as opened, to tell whether there is anything to lose
	let initial = untrack(() => JSON.stringify($state.snapshot(draft)));
	const changed = () => JSON.stringify($state.snapshot(draft)) !== initial;
	let previewForm = $state<HTMLFormElement | null>(null);
	/** The name each field of the file had, to tell a rename from a removal and an addition. */
	const names = new Map<FieldDraft, string>(untrack(() => (isNew ? [] : draft.fields.map((field) => [field, field.name]))));

	let code = $derived(data.model.code[draft.slug]);
	let pending = $derived(data.model.loaded !== data.model.current);
	let targets = $derived([...new Set([...data.collections.filter((c) => !c.single && !c.system).map((c) => c.slug), ...(draft.slug ? [draft.slug] : [])])]);
	let preview = $state<Preview | null>(null);
	let error = $state('');
	let waiting = $state(false);
	let failed = $state(false);
	/** True while the dialog or the request is about deleting the collection. */
	let deleting = $state(false);

	const flag = (key: string, on: boolean) => {
		if (on) draft[key] = true;
		else delete draft[key];
	};
	const text = (target: Record<string, unknown>, key: string, value: string) => {
		if (value) target[key] = value;
		else delete target[key];
	};
	function label(key: 'singular' | 'plural', value: string) {
		const labels = { ...draft.labels };
		text(labels, key, value);
		if (Object.keys(labels).length) draft.labels = labels;
		else delete draft.labels;
	}
	function publicRead(on: boolean) {
		if (on) draft.access = { read: 'public' };
		else delete draft.access;
	}

	function change() {
		const collection = $state.snapshot(draft) as unknown;
		const files = data.model.collections as unknown[];
		const collections = isNew
			? [...files, collection]
			: data.model.collections.flatMap((c) => (c.slug !== data.slug ? [c as unknown] : deleting ? [] : [collection]));
		const renamed = draft.fields.flatMap((field) => {
			const from = names.get(field);
			return from !== undefined && from !== field.name ? [[field.name, from]] : [];
		});
		const renames = !deleting && renamed.length ? { [draft.slug]: Object.fromEntries(renamed) } : {};
		return JSON.stringify({ base: data.model.current, collections, renames });
	}

	const submit: SubmitFunction = ({ formData, action }) => {
		formData.set('change', change());
		error = '';
		return async ({ result }) => {
			if (result.type === 'failure') {
				preview = null;
				error = String(result.data?.message ?? '');
			} else if (result.type === 'error') error = result.error.message;
			else if (result.type === 'success' && action.search === '?/preview') preview = result.data?.preview as Preview;
			else if (result.type === 'success') {
				preview = null;
				initial = JSON.stringify($state.snapshot(draft));
				toast.success(m.saved());
				await restart();
			}
		};
	};

	/** The server restarts after a save; the page goes on once it has read the new file. */
	async function restart() {
		waiting = true;
		failed = false;
		for (let attempt = 0; attempt < 40; attempt++) {
			await new Promise((done) => setTimeout(done, 750));
			try {
				const res = await fetch(resolve('/builder/status'));
				if (res.ok && !(await res.json()).pending) {
					await goto(localizeHref(resolve('/builder')), { invalidateAll: true });
					return;
				}
			} catch {
				// not back yet
			}
		}
		failed = true;
	}

	// Save in the leave dialog starts the usual save, which first shows what it changes
	function saveFromDialog() {
		deleting = false;
		previewForm?.requestSubmit();
	}
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_builder()} · {m.app_name()}'

	a href={localizeHref(resolve('/builder'))} class="text-sm text-muted-foreground hover:text-foreground" '{m.nav_builder()}'
	h1 class="mt-1 text-2xl font-semibold tracking-tight" '{isNew ? m.builder_new() : draft.slug}'

	if failed {
		p class="mt-4 text-sm text-destructive" role=alert '{m.builder_restart_failed()}'
	} else if waiting || pending {
		p class="mt-4 rounded-md border bg-muted p-4 text-sm" role=status '{m.builder_restarting()}'
	}

	form bind:this={previewForm} method=POST action="?/preview" class="mt-6 grid max-w-3xl gap-6" novalidate use:enhance={submit} {
		div class="grid gap-4 sm:grid-cols-2" {
			if isNew {
				div class="grid gap-2" {
					Label for="{id}-slug" '{m.builder_slug()}'
					Input id="{id}-slug" dir=ltr value={draft.slug} oninput={(e) => (draft.slug = e.currentTarget.value)}
				}
			}
			div class="grid gap-2" {
				Label for="{id}-singular" '{m.builder_singular()}'
				Input id="{id}-singular" value={draft.labels?.singular ?? ''} oninput={(e) => label('singular', e.currentTarget.value)}
			}
			div class="grid gap-2" {
				Label for="{id}-plural" '{m.builder_plural()}'
				Input id="{id}-plural" value={draft.labels?.plural ?? ''} oninput={(e) => label('plural', e.currentTarget.value)}
			}
			div class="grid gap-2" {
				Label for="{id}-title" '{m.builder_use_as_title()}'
				select id="{id}-title" class={select} value={draft.useAsTitle ?? ''} onchange={(e) => text(draft, 'useAsTitle', e.currentTarget.value)} {
					option value="" '{m.none()}'
					each draft.fields as field (field) {
						option value={field.name} '{field.name}'
					}
				}
			}
		}
		div class="flex flex-wrap gap-x-6 gap-y-2 text-sm" {
			label class="flex items-center gap-2" {
				input type=checkbox checked={!!draft.single} onchange={(e) => flag('single', e.currentTarget.checked)}
				'{m.builder_single()}'
			}
			label class="flex items-center gap-2" {
				input type=checkbox checked={!!draft.access} onchange={(e) => publicRead(e.currentTarget.checked)}
				'{m.builder_public()}'
			}
			label class="flex items-center gap-2" {
				input type=checkbox checked={!!draft.orderable} onchange={(e) => flag('orderable', e.currentTarget.checked)}
				'{m.builder_orderable()}'
			}
			label class="flex items-center gap-2" {
				input type=checkbox checked={!!draft.tree} onchange={(e) => flag('tree', e.currentTarget.checked)}
				'{m.builder_tree()}'
			}
			if data.sites.length {
				label class="flex items-center gap-2" {
					input type=checkbox checked={!!draft.shared} onchange={(e) => flag('shared', e.currentTarget.checked)}
					'{m.builder_shared()}'
				}
			}
		}

		div {
			h2 class="mb-2 text-lg font-semibold" '{m.builder_fields()}'
			SchemaFields bind:fields={draft.fields} collections={targets} localization={data.locales > 0} top locked={code?.fields ?? []}
		}

		if error {
			p class="text-sm whitespace-pre-wrap text-destructive" role=alert '{error}'
		}
		div class="flex flex-wrap justify-between gap-3" {
			Button type=submit disabled={waiting || pending} onclick={() => (deleting = false)} '{m.save()}'
			if !isNew && !code {
				Button type=submit variant=destructive disabled={waiting || pending} onclick={() => (deleting = true)} '{m.builder_delete_collection()}'
			}
		}
	}

	AlertDialog open={preview !== null} onOpenChange={(open) => { if (!open) preview = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{deleting ? m.builder_delete_collection() : m.builder_confirm_title()}'
				AlertDialogDescription '{m.builder_confirm_intro()}'
			}
			if preview {
				ul class="grid gap-1 text-sm" {
					each preview.renamed as r (`${r.collection}.${r.to}`) {
						li '{m.builder_renamed({ from: r.from, to: r.to, count: r.entries })}'
					}
					each preview.removed as r (`${r.collection}.${r.field}`) {
						li class="text-destructive" '{m.builder_removed({ field: r.field, count: r.entries })}'
					}
					each preview.invalid as r (r.collection) {
						li '{m.builder_invalid({ collection: r.collection, count: r.entries })}'
					}
				}
			}
			form method=POST action="?/save" use:enhance={submit} {
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant={deleting || preview?.removed.length ? 'destructive' : 'default'} '{m.save()}'
				}
			}
		}
	}

	UnsavedGuard dirty={changed} save={waiting || pending ? undefined : saveFromDialog}
</template>
