<script lang="ts">
	import { conditionMet, slugify, slugSource, type Collection, type Field } from '@brace-cms/schema';
	import AiDraft from '#lib/components/AiDraft.svelte';
	import FieldInput from '#lib/components/FieldInput.svelte';
	import { getContext, setContext } from 'svelte';
	import type { SvelteMap } from 'svelte/reactivity';
	import { askAi, canDraft, entryAi, type EntryAi, type SeoAnswer } from '#lib/ai.js';
	import { blankValue, inLocale, jsonDrafts } from '#lib/fields.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	type Option = { value: string; label: string };
	type Status = 'ok' | 'missing' | 'outdated' | 'review';

	/**
	 * The fields of an entry, edited as one object and submitted as JSON in the `doc` form
	 * field. The page remounts this component when the stored values change.
	 */
	let {
		collection,
		initial,
		issues,
		relationOptions,
		onpause,
		onchange,
		fields = {},
		locales = [],
		defaultLocale = null,
		translations = {},
		translatable = false,
		disabled = false,
		ai,
		locale = $bindable(''),
	}: {
		collection: Collection;
		initial: Record<string, unknown>;
		issues: Record<string, string[]>;
		/** Entries to pick from, by collection slug. */
		relationOptions: Record<string, Option[]>;
		/** Called with the entry two seconds after it last changed. */
		onpause?: (doc: Record<string, unknown>) => void;
		/** Called with the entry on every change, for live preview. */
		onchange?: (doc: Record<string, unknown>) => void;
		/** What the caller may do per field; a field it can't read is hidden, one it can't change is disabled. */
		fields?: Record<string, { read: boolean; update: boolean }>;
		/** The languages of the content, when the collection has localized fields. */
		locales?: { code: string; dir: 'ltr' | 'rtl' }[];
		defaultLocale?: string | null;
		/** How complete each other locale is, as the API reports it. */
		translations?: Record<string, { status: Status; fields: Record<string, Status> }>;
		/** Whether the empty values of a locale may be machine translated. */
		translatable?: boolean;
		/** The whole entry is read only (no right to change it, or locked by someone else). */
		disabled?: boolean;
		/** The AI help this form offers, when the user may use it: where the admin's routes for it are, and which help. */
		ai?: { url: string; seo: boolean; draft: boolean };
		/** The locale being edited; the localized fields show this locale's value. */
		locale?: string;
	} = $props();

	// JSON that doesn't parse yet, kept by the page: the fields are mounted again by a language switch or a load
	const drafts = getContext<SvelteMap<string, string> | undefined>(jsonDrafts);

	let localized = $derived(collection.fields.some((f) => f.localized) && locales.length > 0);
	let codes = $derived(locales.map((l) => l.code));
	const start = () =>
		Object.fromEntries(
			collection.fields.map((f) => [f.name, blankValue(f, structuredClone(initial[f.name]), localized ? codes : undefined)]),
		);
	let doc = $state<Record<string, unknown>>(start());
	// the values of localized fields are maps of locales
	let maps = $derived(doc as Record<string, Record<string, unknown>>);

	$effect(() => {
		const now = $state.snapshot(doc);
		onchange?.(now);
	});

	// the entry as last reported, so only real changes are reported
	let reported = JSON.stringify(doc);
	$effect(() => {
		const now = JSON.stringify(doc);
		if (!onpause || now === reported) return;
		const timer = setTimeout(() => {
			reported = now;
			onpause(JSON.parse(now));
		}, 2000);
		return () => clearTimeout(timer);
	});

	// The AI help. What it suggests is put in the form like typed text, so the page saves, autosaves and warns
	// about leaving as it does for typing; nothing here touches what the page knows to be stored.
	setContext(entryAi, {
		get seo() {
			const url = ai?.seo ? `${ai.url}/seo` : null;
			return url ? () => askAi<SeoAnswer>(url, { doc: $state.snapshot(doc), locale: localized ? locale : undefined }, 'seo') : null;
		},
	} satisfies EntryAi);
	// a draft fills the top-level fields of a few kinds that the user may read and change
	let draftable = $derived(
		ai?.draft && !disabled
			? collection.fields.filter((f) => canDraft(f) && fields[f.name]?.read !== false && fields[f.name]?.update !== false)
			: [],
	);
	const slot = (field: Field) => (field.localized && localized ? maps[field.name] : doc);
	const slotKey = (field: Field) => (field.localized && localized ? locale : field.name);

	/** What an empty slug becomes on save, shown as its placeholder. */
	function slugPlaceholder(name: string) {
		const field = collection.fields.find((f) => f.name === name);
		if (field?.type !== 'slug') return undefined;
		const from = slugSource(collection, field) ?? '';
		const source = field.localized ? maps[from]?.[locale] : doc[from];
		return typeof source === 'string' ? slugify(source) || undefined : undefined;
	}

	const readOnly = (name: string) => disabled || fields[name]?.update === false;
	const dirOf = (code: string) => locales.find((l) => l.code === code)?.dir ?? 'ltr';
	const language = (code: string) => {
		try {
			return new Intl.DisplayNames(getLocale(), { type: 'language' }).of(code) ?? code;
		} catch {
			return code;
		}
	};
	const statusText = (status: Status | undefined) =>
		status === 'missing' ? m.locale_missing() : status === 'outdated' ? m.locale_outdated() : status === 'review' ? m.locale_review() : m.locale_ok();
	/** Whether a localized field has an issue in this locale, or JSON in it that is not valid yet. */
	const hasIssues = (code: string) =>
		Object.keys(issues).some((path) => inLocale(collection, path, code)) || [...(drafts?.keys() ?? [])].some((path) => inLocale(collection, path, code));
</script>

<template lang="braceml">
	input type=hidden name=doc value={JSON.stringify(doc)}

	snippet input(field: Collection['fields'][number]) {
		if field.localized && localized {
			div lang={locale} dir={dirOf(locale)} class="grid gap-1" {
				p class="text-xs text-muted-foreground" '{language(locale)}'
				FieldInput(
					field={field}
					bind:value={maps[field.name][locale]}
					path="{field.name}.{locale}"
					issues={issues}
					relationOptions={relationOptions}
					placeholder={slugPlaceholder(field.name)}
					disabled={readOnly(field.name)}
				)
			}
		} else {
			FieldInput(
				field={field}
				bind:value={doc[field.name]}
				path={field.name}
				issues={issues}
				relationOptions={relationOptions}
				placeholder={slugPlaceholder(field.name)}
				disabled={readOnly(field.name)}
			)
		}
	}

	if ai && draftable.length {
		AiDraft(
			fields={draftable}
			url="{ai.url}/draft"
			locale={localized ? locale : ""}
			snapshot={() => $state.snapshot(doc)}
			read={(field) => slot(field)[slotKey(field)]}
			write={(field, value) => (slot(field)[slotKey(field)] = value)}
		)
	}

	if localized && locales.length > 1 {
		div role=group aria-label={m.locales_label()} class="flex flex-wrap gap-1" {
			each locales as l (l.code) {
				button(
					type=button
					aria-pressed={l.code === locale}
					data-active={l.code === locale}
					onclick={() => (locale = l.code)}
					class="inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm hover:bg-muted data-[active=true]:border-primary data-[active=true]:bg-primary data-[active=true]:text-primary-foreground"
				) {
					span '{language(l.code)}'
					span class="text-xs opacity-70" '{l.code}'
					if l.code === defaultLocale {
						span class="text-xs opacity-70" '{m.locale_default()}'
					} else if translations[l.code] {
						span(
							class="size-2 rounded-full data-[status=missing]:bg-destructive data-[status=outdated]:bg-amber-500 data-[status=review]:bg-sky-500 data-[status=ok]:bg-emerald-500"
							data-status={translations[l.code].status}
							aria-hidden=true
						)
						span class="sr-only" '{statusText(translations[l.code].status)}'
					}
					if hasIssues(l.code) {
						span class="font-bold text-destructive" role=img aria-label={m.locale_has_errors()} '!'
					}
				}
			}
		}
	}

	if translatable && translations[locale]?.status === 'missing' {
		div > button(type=submit formaction="?/translate" name=to value={locale} class="rounded-md border px-3 py-1.5 text-sm hover:bg-muted") '{m.translate_from({ language: language(defaultLocale ?? "") })}'
	} else if translations[locale]?.status === 'review' {
		p role=note class="text-sm text-muted-foreground" '{m.translate_review()}'
	}

	key locale {
		each collection.fields as field (field.name) {
			if conditionMet(field.condition, doc) && fields[field.name]?.read !== false {
				if fields[field.name]?.update === false {
					fieldset disabled class="contents" {
						@render input(field)
					}
				} else {
					@render input(field)
				}
			}
		}
	}
</template>
