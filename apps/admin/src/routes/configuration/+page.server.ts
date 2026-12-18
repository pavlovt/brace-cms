import { error, redirect } from '@sveltejs/kit';
import { tabsFor } from '#lib/configuration.js';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import type { PageServerLoad } from './$types';

/** The section has no page of its own: it opens its first tab. */
export const load: PageServerLoad = ({ locals }) => {
	const [first] = tabsFor(locals.permissions, locals.ai);
	if (!first) error(404, m.not_found());
	redirect(307, localizeHref(`/configuration/${first.slug}`));
};
