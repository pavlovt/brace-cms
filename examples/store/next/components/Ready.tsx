'use client';
import { $effect } from '@re-runes/react';

/** Marks the page as usable once React has taken it over: the tests wait for this before they click. */
export function Ready() {
	$effect(() => {
		document.documentElement.dataset.ready = 'true';
	});
	return null;
}
