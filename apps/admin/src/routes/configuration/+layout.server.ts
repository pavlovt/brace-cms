import { error } from '@sveltejs/kit';
import { tabsFor } from '#lib/configuration.js';
import { m } from '#lib/paraglide/messages.js';
import { deLocalizeHref } from '#lib/paraglide/runtime.js';
import type { LayoutServerLoad } from './$types';

/** A role that may use none of the tabs, or not this one, finds nothing here; the API refuses the data as well. */
export const load: LayoutServerLoad = ({ locals, url }) => {
	const tabs = tabsFor(locals.permissions, locals.ai);
	if (!tabs.length) error(404, m.not_found());
	const tab = deLocalizeHref(url.pathname).split('/')[2];
	if (tab && !tabs.some((one) => one.slug === tab)) error(404, m.not_found());
};
