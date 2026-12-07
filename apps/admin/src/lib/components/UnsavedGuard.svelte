<script lang="ts">
	import { beforeNavigate, goto } from '$app/navigation';
	import { tick, untrack } from 'svelte';
	import type { ActionResult } from '@sveltejs/kit';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';

	// Asks before work that is not saved is lost: on leaving the page, or before what is passed to
	// ask(). It watches a form (what it holds against what it held when loaded or last saved; Save
	// submits it), or takes dirty() and save() for state that is not in a form.
	let {
		form = null,
		ignore = [],
		dirty,
		save,
	}: {
		form?: HTMLFormElement | null;
		/** Fields of the form that its save doesn't store, such as the inputs of a test. */
		ignore?: string[];
		dirty?: () => boolean;
		/** Starts a save. Without it and without a form, the dialog has no Save button. */
		save?: () => void;
	} = $props();

	const held = (el: HTMLFormElement | null) =>
		el ? JSON.stringify([...new FormData(el)].filter(([name]) => !ignore.includes(name))) : '';
	let clean = '';
	$effect(() => {
		const el = form;
		untrack(() => (clean = held(el)));
	});
	const unsaved = () => (dirty ? dirty() : held(form) !== clean);

	type Destination = { url: URL; reload: boolean; delta?: number } | { then: () => void };
	let leavingTo = $state<Destination | null>(null);
	let afterSave: Destination | null = null;
	let allowLeave = false;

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
		if ('then' in to) return to.then();
		allowLeave = true;
		if (to.delta) history.go(to.delta);
		else if (to.reload) location.href = to.url.href;
		else goto(to.url);
	}
	function saveAndLeave() {
		afterSave = leavingTo;
		leavingTo = null;
		if (save) save();
		else form?.requestSubmit();
	}

	/** Runs then() at once, or after asking when there are changes that are not saved (closing a sheet, say). */
	export function ask(then: () => void) {
		if (unsaved()) leavingTo = { then };
		else then();
	}

	/**
	 * For the enhance callback of the watched form, and of a form whose redirect leaves the page, in
	 * place of update(). After a save the form counts as unchanged, the page's own redirect doesn't
	 * ask, and a save the dialog asked for goes on to where the user was going.
	 */
	export async function done(result: ActionResult, update: () => Promise<void>) {
		const to = afterSave;
		afterSave = null;
		const ok = result.type === 'success' || result.type === 'redirect';
		// leaving now: reloading this page or following its redirect would only race the navigation
		if (ok && to && !('then' in to)) return leave(to);
		if (result.type === 'redirect') allowLeave = true;
		await update();
		if (!ok) return;
		await tick();
		clean = held(form);
		if (to) leave(to);
	}
</script>

<template lang="braceml">
	AlertDialog open={leavingTo !== null} onOpenChange={(open) => { if (!open) leavingTo = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.unsaved_title()}'
				AlertDialogDescription '{m.unsaved_description()}'
			}
			AlertDialogFooter {
				AlertDialogCancel type=button '{m.unsaved_stay()}'
				Button variant=destructive onclick={() => leavingTo && leave(leavingTo)} '{m.unsaved_discard()}'
				if save || form {
					Button onclick={saveAndLeave} '{m.save()}'
				}
			}
		}
	}
</template>
