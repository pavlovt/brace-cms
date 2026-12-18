'use client';
import { useEffect } from 'react';

/** Marks the page as usable once React has taken it over: the tests wait for this before they click. */
export function Ready() {
	useEffect(() => {
		document.documentElement.dataset.ready = 'true';
	}, []);
	return null;
}
