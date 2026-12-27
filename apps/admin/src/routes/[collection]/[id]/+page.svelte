<script lang="ts">
	import { enhance } from '$app/forms';
	import { beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ActionResult } from '@sveltejs/kit';
	import { toast } from 'svelte-sonner';
	import { setContext, tick, untrack } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
	import { collectionLabel, localize } from '@brace-cms/schema';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import ScrollTextIcon from '@lucide/svelte/icons/scroll-text';
	import PanelRightIcon from '@lucide/svelte/icons/panel-right';
	import EntryFields from '#lib/components/EntryFields.svelte';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import HistoryPanel from '#lib/components/HistoryPanel.svelte';
	import OrderActions from '#lib/components/OrderActions.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button, buttonVariants } from '#lib/components/ui/button/index.js';
	import { entryTitle, inLocale, jsonDrafts, stageText } from '#lib/fields.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { page } from '$app/state';
	import { deLocalizeUrl, getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let collection = $derived(data.collection);
	// JSON that doesn't parse yet, and money that isn't an amount yet, by field: only the fields of the language on show
	// are in the page, so the page keeps them all, and a save, an autosave and leaving all wait for them. See FieldInput.
	const drafts = new SvelteMap<string, string>();
	setContext(jsonDrafts, drafts);
	// What the form starts from: the stored entry, or after a failed save without scripts what was sent. A form
	// that shows the entry already keeps what it holds when a save fails, with what was typed while it was on
	// its way. Other things on the page (comments, schedules, stages) reload the data too, and must not replace
	// edits that are not stored yet; restoring a version and taking over an entry do.
	let shown: { entry: string; values: Record<string, unknown> } | null = null;
	let keeping = false;
	let replaceForm = false;
	let values = $derived.by<Record<string, unknown>>(() => {
		const sent = form && 'values' in form ? (form.values as Record<string, unknown> | null) : null;
		const entry = `${data.collection.slug}/${data.doc?.id ?? ''}`;
		const same = shown?.entry === entry;
		keeping = same && untrack(() => !replaceForm && !discarding && (!!sent || unsaved()));
		if (!keeping || !shown) shown = { entry, values: (same ? null : sent) ?? data.doc ?? {} };
		return shown.values;
	});
	// what the autosave was refused for, until the next one is not
	let autosaveIssues = $state<Record<string, string[]>>({});
	let issues = $derived<Record<string, string[]>>({ ...((form && 'issues' in form ? form.issues : null) ?? {}), ...autosaveIssues });

	// the forms being sent, so each button waits and one click is one request; the handler of each form ends its wait
	const sending = new SvelteSet<'stage' | 'comment' | 'schedule' | 'release'>();
	// the session ended while the form was open: the edits stay, and say so until they are saved
	let signedOut = $state(false);
	/**
	 * A request that failed outright (offline, a 500) would replace the page with the error page, and the
	 * edits on it. So would a session that has ended: it is answered with a redirect to the login page.
	 * When this is true the answer has been dealt with and the form stays as it is. `redirects` is for the
	 * form of a new entry, which is sent to the entry it made.
	 */
	function answered(result: ActionResult, name?: 'stage' | 'comment' | 'schedule' | 'release', redirects = false) {
		if (name) sending.delete(name);
		if (result.type === 'redirect') {
			const to = deLocalizeUrl(new URL(result.location, page.url)).pathname;
			if (redirects && to.startsWith(`/${collection.slug}/`)) return false;
			signedOut = true;
			return true;
		}
		if (result.type !== 'error') return false;
		toast.error(m.request_failed());
		return true;
	}
	let heading = $derived(
		collection.single
			? collectionLabel(collection, false)
			: data.doc
				? m.edit_entry({ name: entryTitle(collection, data.doc, m.untitled(), data.contentLocales.defaultLocale ?? undefined) })
				: m.new_entry({ name: collectionLabel(collection, false) }),
	);
	// The AI help of the form, for a user who may use it and change the entry: a suggestion for the SEO group, and for
	// a new entry a draft. What comes back goes in the form like typing; it is never stored or counted as saved here.
	let ai = $derived.by(() => {
		if (!data.ai?.allowed || !data.allowed.save) return undefined;
		const seo = collection.fields.some(
			(f) => f.type === 'group' && f.seo && f.ai !== false && data.fields[f.name]?.read !== false && data.fields[f.name]?.update !== false,
		);
		return { url: `${page.url.pathname.replace(/\/$/, '')}/ai`, seo, draft: !data.doc };
	});
	let saving = $state(false);
	let asTask = $state(false);
	let showHistory = $state(false);

	// the language being edited: localized fields show its value, and the preview is its page
	let hasLocalized = $derived(collection.fields.some((f) => f.localized) && data.contentLocales.locales.length > 0);
	let locale = $state('');
	$effect.pre(() => {
		if (!locale) locale = data.contentLocales.defaultLocale ?? '';
	});

	// Preview: a link to the entry's page on the site, with a token that reads drafts. Live
	// preview shows it beside the form and sends each change to it, only to its own origin.
	let live = $state(false);
	let previewUrl = $state<string | null>(null);
	let frame = $state<HTMLIFrameElement | null>(null);
	let latest: Record<string, unknown> | null = null;

	async function previewLink() {
		const query = hasLocalized && locale ? `?locale=${encodeURIComponent(locale)}` : '';
		try {
			const res = await fetch(`${page.url.pathname.replace(/\/$/, '')}/preview${query}`, { method: 'POST' });
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				toast.error(body.error ?? m.request_failed());
				return null;
			}
			return body.url as string;
		} catch {
			toast.error(m.request_failed());
			return null;
		}
	}
	// a link being asked for: the buttons wait, so a second click doesn't open a second tab
	let previewing = $state(false);
	async function openPreview() {
		if (previewing) return;
		previewing = true;
		// opened first, so the browser doesn't block it as a pop-up
		const tab = window.open('', '_blank');
		try {
			const url = await previewLink();
			if (url && tab) tab.location.href = url;
			else tab?.close();
		} finally {
			previewing = false;
		}
	}
	async function toggleLive() {
		if (live) {
			live = false;
			return;
		}
		previewing = true;
		const at = visit;
		try {
			const url = await previewLink();
			// another entry was opened meanwhile
			if (at !== visit) return;
			previewUrl = url;
			live = url !== null;
		} finally {
			previewing = false;
		}
	}
	function sendPreview() {
		if (!live || !previewUrl || !frame?.contentWindow || !latest) return;
		// the entry as the page for the locale being edited shows it
		const doc = hasLocalized ? localize(collection, latest, locale, data.contentLocales.defaultLocale) : latest;
		frame.contentWindow.postMessage(
			{ type: 'brace-cms:preview', collection: collection.slug, id: data.doc?.id, doc, locale: hasLocalized ? locale : undefined },
			new URL(previewUrl).origin,
		);
	}
	function onChange(doc: Record<string, unknown>) {
		latest = doc;
		current = JSON.stringify(doc);
		stored ??= current;
		sendPreview();
	}
	// another language has another page, and its own link
	let linkedLocale = untrack(() => locale);
	$effect(() => {
		if (!live || locale === linkedLocale) return;
		linkedLocale = locale;
		previewLink().then((url) => url && (previewUrl = url));
	});
	$effect(() => {
		if (!live || !previewUrl) return;
		const origin = new URL(previewUrl).origin;
		// the site says when it is ready, so it gets the entry as it is now
		const listener = (event: MessageEvent) => {
			if (event.origin === origin && event.source === frame?.contentWindow && event.data?.type === 'brace-cms:ready') sendPreview();
		};
		window.addEventListener('message', listener);
		return () => window.removeEventListener('message', listener);
	});
	let scheduleIssues = $derived<Record<string, string[]>>(
		(form && 'scheduleIssues' in form ? (form.scheduleIssues as Record<string, string[]>) : null) ?? {},
	);
	let dateTimeFormat = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }));

	// Autosave, for entries that exist: "saved" also brings the status the save gave the entry,
	// since the page doesn't reload while you type
	type Autosave = { state: 'idle' | 'saving' | 'invalid' | 'failed' } | { state: 'saved'; at: Date; status: string };
	let autosave = $state<Autosave>({ state: 'idle' });
	let liveStatus = $derived(autosave.state === 'saved' ? autosave.status : data.doc?.status);
	// the version the form started from, moved on by each autosave
	let version = $state('');
	let ownSave = false;
	$effect.pre(() => {
		const loaded = String(data.version ?? '');
		values;
		// kept edits keep their version too, so a change made by someone else is reported, not overwritten
		if (!keeping || ownSave) version = loaded;
		ownSave = false;
	});

	// one autosave at a time, each starting from the version the one before it made
	let pending = Promise.resolve();
	// counts the entries this page component has shown: what was asked for an earlier one is not for this form
	let visit = 0;
	function queueAutosave(doc: Record<string, unknown>) {
		// while leaving is being asked about, saving would take the choice away
		if (leavingTo || discarding) held = doc;
		else {
			const at = visit;
			pending = pending.then(() => autosaveNow(doc, at));
		}
	}

	// While someone else has the entry open, it is read-only here
	// The server says who has it when the page is sent; the page then keeps asking while it is open.
	let lockedBy = $state<string | null>(untrack(() => data.lockedBy));
	let lockedEntry = untrack(() => data.doc?.id);
	$effect.pre(() => {
		// another entry in the same page component
		const id = data.doc?.id;
		if (id === lockedEntry) return;
		lockedEntry = id;
		lockedBy = data.lockedBy;
		visit++;
		// the preview is of the entry that was left, with a token for it only
		live = false;
		previewUrl = null;
	});
	let lockUrl = $derived(data.doc && data.allowed.save ? `${page.url.pathname.replace(/\/$/, '')}/lock?entry=${encodeURIComponent(data.doc.id)}` : null);
	async function takeLock(url: string, takeover = false) {
		try {
			const res = await fetch(takeover ? `${url}&takeover=1` : url, { method: 'POST' });
			// a refusal of the request itself says nothing about who has the entry
			if (!res.ok) return;
			const body = await res.json();
			lockedBy = body.mine ? null : (body.lockedBy?.email ?? null);
		} catch {
			// offline: the save will say what is wrong
		}
	}
	let takingOver = $state(false);
	async function takeOver() {
		if (!lockUrl || takingOver) return;
		takingOver = true;
		try {
			// what was typed before the lock was seen stays, and is saved only if the entry has not changed since
			const typed = stored !== null && current !== stored;
			await takeLock(lockUrl, true);
			// what the other one saved meanwhile
			replaceForm = !typed;
			await invalidateAll();
		} finally {
			takingOver = false;
		}
	}
	$effect(() => {
		const url = lockUrl;
		if (!url) return;
		const release = () => navigator.sendBeacon(`${url}&release=1`);
		takeLock(url);
		const timer = setInterval(() => takeLock(url), 30_000);
		window.addEventListener('pagehide', release);
		return () => {
			clearInterval(timer);
			window.removeEventListener('pagehide', release);
			release();
		};
	});

	let timeFormat = $derived(new Intl.DateTimeFormat(getLocale(), { timeStyle: 'short' }));

	async function autosaveNow(doc: Record<string, unknown>, at: number) {
		// JSON that doesn't parse is not in the doc: the last text that did would be stored in its place
		if (at !== visit || !data.doc || lockedBy !== null || drafts.size) return;
		autosave = { state: 'saving' };
		try {
			const res = await fetch(`${page.url.pathname.replace(/\/$/, '')}/autosave`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ doc, version }),
			});
			if (at !== visit) return;
			// the login page answered: the session has ended, and trying again would not change that
			if (res.redirected) {
				signedOut = true;
				retryAutosave = false;
				autosave = { state: 'failed' };
				return;
			}
			const body = await res.json();
			if (at !== visit) return;
			if (body.ok) {
				version = body.version;
				stored = JSON.stringify(doc);
				signedOut = false;
			}
			if (res.status === 412) toast.error(m.entry_stale());
			// the fields the API refused, shown next to them as a save shows them
			autosaveIssues = !body.ok && body.issues && typeof body.issues === 'object' ? body.issues : {};
			retryAutosave = !body.ok && res.status >= 500;
			autosave = body.ok ? { state: 'saved', at: new Date(body.updatedAt), status: body.status } : { state: res.status === 400 ? 'invalid' : 'failed' };
		} catch {
			if (at !== visit) return;
			retryAutosave = true;
			autosave = { state: 'failed' };
		}
	}

	// A draft that could not be sent (offline, a server error) is sent again when the browser is back
	// online or the tab is looked at again, without waiting for another keystroke.
	let retryAutosave = false;
	$effect(() => {
		const retry = () => {
			// not for an entry that was left, a save on its way (it sends everything), or one that can't be changed
			if (!retryAutosave || !latest || saving || !data.doc || !data.allowed.save || lockedBy !== null) return;
			retryAutosave = false;
			queueAutosave(latest);
		};
		window.addEventListener('online', retry);
		window.addEventListener('focus', retry);
		return () => {
			window.removeEventListener('online', retry);
			window.removeEventListener('focus', retry);
		};
	});

	// Leaving with changes that are not stored (typed in the last moments, refused by the
	// autosave, or in a new entry) asks first. The entry as the form holds it, and as stored.
	let current = '';
	let stored: string | null = null;
	// an autosave that waits for the answer, and whether the answer was to drop it
	let discarding = false;
	let held: Record<string, unknown> | null = null;
	let startedWith: unknown = null;
	$effect.pre(() => {
		const now = values;
		replaceForm = false;
		discarding = false;
		held = null;
		// A form that starts over (a load, a save, another entry) starts over in all it was keeping. Other
		// answers of the page, a comment or a schedule, change `form` and `data` but keep the edits, and what
		// the form was last stored as: forgetting it would make edits that were never stored count as stored.
		if (now === startedWith) return;
		startedWith = now;
		// after a failed save without scripts the form shows what was sent, which is still not stored
		if (!(form && 'values' in form && form.values === now)) stored = null;
		autosave = { state: 'idle' };
		autosaveIssues = {};
		retryAutosave = false;
		untrack(() => drafts.clear());
		});
	type Destination = { url: URL; reload: boolean; delta?: number };
	let leavingTo = $state<Destination | null>(null);
	let saveThenLeave: Destination | null = null;
	let allowLeave = false;
	let entryForm = $state<HTMLFormElement | null>(null);
	const unsaved = () => data.allowed.save && lockedBy === null && ((stored !== null && current !== stored) || drafts.size > 0);

	/** Shows the JSON that doesn't parse: in its language, with the cursor in it. */
	async function showDraft(formElement: HTMLElement) {
		const where = (name: string) => data.contentLocales.locales.find((l) => inLocale(collection, name, l.code))?.code;
		const names = [...drafts.keys()];
		// one on show already first
		const code = where(names.find((name) => !where(name) || where(name) === locale) ?? names[0] ?? '');
		if (code && code !== locale) {
			locale = code;
			await tick();
		}
		formElement.querySelector<HTMLElement>('[data-json][aria-invalid="true"]')?.focus();
	}

	beforeNavigate((navigation) => {
		if (allowLeave) {
			allowLeave = false;
			return;
		}
		if (!unsaved()) return;
		navigation.cancel();
		// closing the tab, reloading or signing out: only the browser's own question can be shown
		if (navigation.type === 'leave' || !navigation.to) return;
		leavingTo = { url: navigation.to.url, reload: navigation.willUnload, delta: navigation.type === 'popstate' ? navigation.delta : undefined };
	});

	function leave(to: Destination) {
		leavingTo = null;
		allowLeave = true;
		if (to.delta) history.go(to.delta);
		else if (to.reload) location.href = to.url.href;
		else goto(to.url);
	}
	function discardAndLeave(to: Destination) {
		discarding = true;
		leave(to);
	}
	function stay() {
		leavingTo = null;
		if (held) queueAutosave(held);
		held = null;
	}
	function saveAndLeave() {
		saveThenLeave = leavingTo;
		leavingTo = null;
		entryForm?.requestSubmit();
	}
</script>

<template lang="braceml">
	svelte:head > title '{heading} · {m.app_name()}'

	if !collection.single {
		a(
			href={localizeHref(resolve('/[collection]', { collection: collection.slug }))}
			class="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		) {
			ArrowLeftIcon class="size-4 rtl:rotate-180"
			'{m.back_to_list({ name: collectionLabel(collection) })}'
		}
	}
	div class="flex flex-wrap items-center gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{heading}'
		if data.doc {
			StatusBadge status={liveStatus}
			if data.doc.stage {
				Badge variant=outline '{m.stage()}: {stageText(collection, data.doc.stage)}'
			}
			if data.workflow.stages.length {
				form(
					method=POST
					action="?/stage"
					onsubmit={() => sending.add('stage')}
					class="flex items-center gap-1"
					use:enhance={async ({ formData }) => {
						// an autosave on its way moves the version this starts from
						await pending;
						formData.set('_version', version);
						return async ({ result, update }) => {
							if (answered(result, 'stage')) return;
							if (result.type === 'success') {
								toast.success(m.moved());
								// the move was this editor's own write, so the form goes on from the version it made
								ownSave = true;
							} else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.load_failed()));
							await update({ reset: false });
						};
					}}
				) {
					input type=hidden name=_version value={version}
					select name=stage aria-label={m.move_to()} class="h-8 rounded-md border bg-transparent px-2 text-sm" {
						each data.workflow.stages as stage (stage) {
							option value={stage} '{stageText(collection, stage)}'
						}
					}
					Button type=submit variant=outline size=sm disabled={sending.has('stage')} '{m.move()}'
				}
			}
			div class="ms-auto flex gap-1" {
				if collection.preview {
					Button variant=ghost size=sm disabled={previewing} onclick={openPreview} {
						ExternalLinkIcon class="size-4"
						'{m.open_preview()}'
					}
					Button variant=ghost size=sm disabled={previewing} onclick={toggleLive} aria-pressed={live} class="hidden lg:inline-flex" {
						PanelRightIcon class="size-4 rtl:-scale-x-100"
						'{m.live_preview()}'
					}
				}
				Button variant=ghost size=sm onclick={() => (showHistory = true)} {
					HistoryIcon class="size-4"
					'{m.history()}'
				}
				if page.data.permissions?.admin {
					a href="{localizeHref(resolve('/audit'))}?collection={encodeURIComponent(collection.slug)}&entry={encodeURIComponent(String(data.doc.id))}" class={buttonVariants({ variant: 'ghost', size: 'sm' })} {
						ScrollTextIcon class="size-4"
						'{m.activity()}'
					}
				}
			}
		}
	}

	div class="mt-6 grid gap-6 data-[live=true]:lg:grid-cols-2" data-live={live} {
		form(
			bind:this={entryForm}
			method=POST
			action="?/save"
			class="grid max-w-3xl content-start gap-6"
			novalidate
			use:enhance={async ({ formElement, formData, submitter, cancel }) => {
				const unpublishing = submitter?.getAttribute('formaction') === '?/unpublish';
				if (drafts.size && !unpublishing) {
					cancel();
					saveThenLeave = null;
					toast.error(m.fix_errors());
					await showDraft(formElement);
					return;
				}
				saving = true;
				signedOut = false;
				autosaveIssues = {};
				// an autosave on its way moves the version this save starts from
				await pending;
				formData.set('_version', version);
				return async ({ result, update }) => {
					saving = false;
					const to = saveThenLeave;
					saveThenLeave = null;
					// the form stays as it is, and so does the question about leaving
					if (answered(result, undefined, !data.doc)) {
						leavingTo = to;
						return;
					}
					// stored now; a new entry also redirects to itself, which must not ask
					if (!unpublishing && (result.type === 'success' || result.type === 'redirect')) {
						stored = String(formData.get('doc'));
						ownSave = true;
						retryAutosave = false;
						if (to) {
							toast.success(m.saved());
							leave(to);
							return;
						}
					}
					// keep what the user typed when the save fails
					await update({ reset: false });
					if (result.type === 'success') {
						const data = result.data ?? {};
						toast.success('approved' in data ? m.translate_approved() : 'translated' in data ? m.translated() : data.unpublished ? m.unpublished() : data.published ? m.status_published() : m.saved());
						if (Array.isArray(data.terms) && data.terms.length) toast.warning(m.translate_terms({ terms: data.terms.join(', ') }));
					} else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.fix_errors()));
				};
			}}
		) {
			if signedOut {
				p role=alert class="text-sm text-destructive" {
					'{m.session_ended()} '
					a href={localizeHref('/login')} target=_blank rel=noopener class="underline" '{m.login_title()}'
				}
			}
			if issues[''] {
				p role=alert class="text-sm text-destructive" '{issues[""].join(" ")}'
			}

			if lockedBy !== null {
				div role=alert class="flex flex-wrap items-center gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" {
					span '{m.entry_locked({ user: lockedBy })}'
					Button type=button variant=outline size=sm disabled={takingOver} onclick={takeOver} '{m.entry_take_over()}'
				}
			}
			input type=hidden name=_version value={version}

			if !data.allowed.save {
				p role=note class="rounded-md border bg-muted/50 p-3 text-sm text-muted-foreground" '{m.read_only()}'
			}

			fieldset disabled={!data.allowed.save || lockedBy !== null} class="contents" {
				key values {
					EntryFields collection={collection} initial={values} issues={issues} relationOptions={data.relationOptions} fields={data.fields} locales={hasLocalized ? data.contentLocales.locales : []} defaultLocale={data.contentLocales.defaultLocale} translations={data.translations} translatable={!!data.doc && data.allowed.save && data.allowed.translate && lockedBy === null} disabled={!data.allowed.save || lockedBy !== null} ai={ai} bind:locale={locale} onpause={data.doc && data.allowed.save ? queueAutosave : undefined} onchange={onChange}
				}
			}

			div class="flex flex-wrap gap-2" {
				if data.allowed.save && lockedBy === null {
					Button type=submit variant=outline disabled={saving} '{saving ? m.saving() : m.save_draft()}'
					if data.allowed.publish {
						Button type=submit formaction="?/publish" disabled={saving || data.workflow.needs !== null} '{m.publish()}'
						if data.workflow.needs {
							span class="self-center text-sm text-muted-foreground" '{m.publish_needs_stage({ stage: stageText(collection, data.workflow.needs) })}'
						}
					}
				}
				span class="self-center text-sm text-muted-foreground data-[bad=true]:text-destructive" aria-live=polite data-bad={autosave.state === 'invalid' || autosave.state === 'failed'} {
					if autosave.state === 'saving' {
						'{m.autosaving()}'
					} else if autosave.state === 'saved' {
						'{m.autosaved({ time: timeFormat.format(autosave.at) })}'
					} else if autosave.state === 'invalid' {
						'{m.autosave_invalid()}'
					} else if autosave.state === 'failed' {
						'{m.autosave_failed()}'
					}
				}
				if data.doc && liveStatus !== 'draft' && data.allowed.publish {
					Button type=submit formaction="?/unpublish" formnovalidate variant=ghost class="ms-auto" disabled={saving} '{m.unpublish()}'
				}
			}
		}
		if live && previewUrl {
			aside class="sticky top-4 hidden h-[calc(100svh-6rem)] lg:block" aria-label={m.live_preview()} {
				iframe bind:this={frame} src={previewUrl} title={m.live_preview()} class="size-full rounded-md border bg-white" onload={sendPreview}
			}
		}
	}

	AlertDialog open={leavingTo !== null} onOpenChange={(open) => { if (!open) stay(); }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.unsaved_title()}'
				AlertDialogDescription '{m.unsaved_description()}'
			}
			AlertDialogFooter {
				AlertDialogCancel type=button '{m.unsaved_stay()}'
				Button variant=destructive onclick={() => leavingTo && discardAndLeave(leavingTo)} '{m.unsaved_discard()}'
				Button onclick={saveAndLeave} disabled={saving} '{m.save_draft()}'
			}
		}
	}

	if data.doc {
		HistoryPanel bind:open={showHistory} collection={collection} current={data.doc} canRestore={data.allowed.save} etag={version} settled={() => pending} onrestore={() => (replaceForm = true)}

		if data.order {
			OrderActions order={data.order} canSave={data.allowed.save && lockedBy === null} etag={version} settled={() => pending} unsaved={unsaved} ondone={() => (replaceForm = true)}
		}

		if data.references {
			section class="mt-8 max-w-3xl rounded-md border p-4" aria-labelledby="used-in-heading" {
				h2 id="used-in-heading" class="text-sm font-medium" '{m.used_in_title()}'
				if data.references.docs.length {
					ul class="mt-2 grid gap-1 text-sm" {
						each data.references.docs as item (`${item.collection}/${item.id}`) {
							@const source = data.collections.find((c) => c.slug === item.collection)
							li class="flex flex-wrap items-center gap-2" {
								span class="text-muted-foreground" '{source ? collectionLabel(source, false) : item.collection}'
								a href={localizeHref(resolve('/[collection]/[id]', { collection: item.collection, id: source?.single ? 'edit' : item.id }))} class="font-medium hover:underline" '{item.title === item.id ? m.untitled() : item.title}'
								StatusBadge status={item.status}
								span class="text-xs text-muted-foreground" dir=ltr '{item.fields.join(", ")}'
							}
						}
					}
				}
				if data.references.total === 0 {
					p class="mt-2 text-sm text-muted-foreground" '{m.used_in_none()}'
				} else if data.references.total > data.references.docs.length {
					p class="mt-2 text-sm text-muted-foreground" '{m.used_in_more({ count: data.references.total - data.references.docs.length })}'
				}
			}
		}

		if data.discussion {
			section class="mt-8 max-w-3xl rounded-md border p-4" aria-labelledby="comments-heading" {
				h2 id="comments-heading" class="text-sm font-medium" '{m.comments_title()}'
				if data.discussion.comments.length {
					ul class="mt-2 grid gap-3 text-sm" {
						each data.discussion.comments as comment (comment.id) {
							li class="rounded border p-2" {
								p class="text-xs text-muted-foreground" '{comment.author.email} · {dateTimeFormat.format(new Date(comment.createdAt))}'
								p class="mt-1 whitespace-pre-wrap data-[done=true]:line-through" data-done={comment.doneAt !== null} '{comment.body}'
								div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" {
									if comment.task {
										span '{comment.assignee ? m.comment_task_for({ user: comment.assignee.email ?? "?" }) : m.comment_task()}'
										form method=POST action="?/commentDone" use:enhance={() => async ({ result, update }) => { if (answered(result)) return; if (result.type === 'failure') toast.error(m.comment_failed()); await update({ reset: false }); }} {
											input type=hidden name=comment value={comment.id}
											input type=hidden name=done value={String(comment.doneAt === null)}
											Button type=submit variant=outline size=sm '{comment.doneAt === null ? m.comment_done() : m.comment_reopen()}'
										}
									}
									if comment.author.id === data.user?.id || data.permissions?.admin {
										form method=POST action="?/commentDelete" class="ms-auto" use:enhance={() => async ({ result, update }) => { if (answered(result)) return; await update({ reset: false }); }} {
											input type=hidden name=comment value={comment.id}
											Button type=submit variant=ghost size=sm class="text-destructive" '{m.delete()}'
										}
									}
								}
							}
						}
					}
				}
				form method=POST action="?/comment" class="mt-3 grid gap-2" onsubmit={() => sending.add('comment')} use:enhance={() => async ({ result, update }) => { if (answered(result, 'comment')) return; if (result.type === 'failure') toast.error(String(result.data?.message ?? m.comment_failed())); await update(); }} {
					Label for="comment-body" class="sr-only" '{m.comment_write()}'
					Textarea id="comment-body" name=body rows={2} placeholder={m.comment_write()} maxlength={5000}
					div class="flex flex-wrap items-center gap-3 text-sm" {
						label class="flex items-center gap-2" {
							input type=checkbox name=task bind:checked={asTask}
							'{m.comment_as_task()}'
						}
						if asTask {
							label class="flex items-center gap-2" {
								'{m.comment_assignee()}'
								select name=assignee class="h-9 rounded-md border bg-background px-2" {
									option value="" '—'
									each data.discussion.people as person (person.id) {
										option value={person.id} '{person.email}'
									}
								}
							}
						}
						Button type=submit variant=outline size=sm class="ms-auto" disabled={sending.has('comment')} '{m.comment_add()}'
					}
				}
			}
		}

		if data.automations.length {
			section class="mt-8 max-w-3xl rounded-md border p-4" aria-labelledby="automations-heading" {
				h2 id="automations-heading" class="text-sm font-medium" '{m.nav_automations()}'
				div class="mt-2 flex flex-wrap gap-2" {
					each data.automations as item (item.id) {
						form method=POST action="?/automation" use:enhance={() => async ({ result, update }) => { if (answered(result)) return; if (result.type === 'success') toast.success(m.automation_started()); else if (result.type === 'failure') toast.error(String(result.data?.message ?? m.automation_not_started())); await update({ reset: false }); }} {
							input type=hidden name=automation value={item.id}
							Button type=submit variant=outline size=sm '{item.name}'
						}
					}
				}
			}
		}

		section class="mt-8 max-w-3xl rounded-md border p-4" aria-labelledby="schedule-heading" {
			h2 id="schedule-heading" class="text-sm font-medium" '{m.schedule_title()}'
			if data.schedules.length {
				ul class="mt-2 grid gap-1 text-sm" {
					each data.schedules as item (item.id) {
						li class="flex flex-wrap items-center gap-2" {
							span '{item.action === "publish" ? m.schedule_publish_at({ time: dateTimeFormat.format(new Date(item.at)) }) : m.schedule_unpublish_at({ time: dateTimeFormat.format(new Date(item.at)) })}'
							if item.author {
								span class="text-xs text-muted-foreground" '{item.author}'
							}
							if data.allowed.publish {
								form method=POST action="?/unschedule" use:enhance={() => async ({ result, update }) => { if (answered(result)) return; toast.success(m.schedule_cancelled()); await update({ reset: false }); }} {
									input type=hidden name=schedule value={item.id}
									Button type=submit variant=ghost size=sm '{m.cancel()}'
								}
							}
						}
					}
				}
			} else if !data.allowed.publish {
				p class="mt-2 text-sm text-muted-foreground" '{m.nothing_scheduled()}'
			}
			if data.allowed.publish {
				form(
					method=POST
					action="?/schedule"
					onsubmit={() => sending.add('schedule')}
					class="mt-3 flex flex-wrap items-end gap-2"
					use:enhance={({ formData }) => {
						// the browser knows the time zone the time was picked in
						const local = String(formData.get('local') ?? '');
						formData.set('at', local ? new Date(local).toISOString() : '');
						return async ({ result, update }) => {
							if (answered(result, 'schedule')) return;
								if (result.type === 'success') toast.success(m.scheduled());
							await update({ reset: result.type === 'success' });
						};
					}}
				) {
					div class="grid gap-1" {
						Label for="schedule-action" class="text-xs" '{m.schedule_action()}'
						select id="schedule-action" name=action class="h-9 rounded-md border bg-transparent px-2 text-sm" {
							option value=publish '{m.publish()}'
							option value=unpublish '{m.unpublish()}'
						}
					}
					div class="grid gap-1" {
						Label for="schedule-at" class="text-xs" '{m.schedule_when()}'
						Input id="schedule-at" name=local type=datetime-local required class="w-auto" aria-invalid={scheduleIssues.at ? true : undefined} aria-describedby={scheduleIssues.at ? 'schedule-error' : undefined}
					}
					Button type=submit variant=outline disabled={sending.has('schedule')} '{m.schedule_submit()}'
					if scheduleIssues.at {
						p id="schedule-error" class="basis-full text-sm text-destructive" '{scheduleIssues.at.join(" ")}'
					}
				}
			}

			if data.allowed.releases {
				h2 class="mt-6 text-sm font-medium" '{m.nav_releases()}'
				if data.inReleases.length {
					ul class="mt-2 grid gap-1 text-sm" {
						each data.inReleases as release (release.id) {
							li {
								'{release.action === "publish" ? m.publish() : m.unpublish()}: '
								a href={localizeHref(`/releases/${release.id}`)} class="font-medium hover:underline" '{release.name}'
							}
						}
					}
				}
				if data.releases.length {
					form(
						method=POST
						action="?/addToRelease"
						onsubmit={() => sending.add('release')}
						class="mt-3 flex flex-wrap items-end gap-2"
						use:enhance={() => async ({ result, update }) => {
							if (answered(result, 'release')) return;
								if (result.type === 'success') toast.success(m.added_to_release());
							else if (result.type === 'failure') toast.error(m.release_add_failed());
							await update({ reset: false });
						}}
					) {
						div class="grid gap-1" {
							Label for="release-action" class="text-xs" '{m.schedule_action()}'
							select id="release-action" name=action class="h-9 rounded-md border bg-transparent px-2 text-sm" {
								option value=publish '{m.publish()}'
								option value=unpublish '{m.unpublish()}'
							}
						}
						div class="grid gap-1" {
							Label for="release-pick" class="text-xs" '{m.release()}'
							select id="release-pick" name=release class="h-9 rounded-md border bg-transparent px-2 text-sm" {
								each data.releases as release (release.id) {
									option value={release.id} '{release.name}'
								}
							}
						}
						Button type=submit variant=outline disabled={sending.has('release')} '{m.add_to_release()}'
					}
				} else {
					p class="mt-2 text-sm text-muted-foreground" {
						'{m.no_open_releases()} '
						a href={localizeHref('/releases')} class="underline" '{m.new_release()}'
					}
				}
			}
		}
	}
</template>
