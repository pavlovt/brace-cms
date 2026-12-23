import { redirect } from '@sveltejs/kit';
import { siteCookie } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** Picks the site to edit. A POST, because SvelteKit would load a link's page ahead of the click. */
export const POST: RequestHandler = async ({ request, cookies, locals, url }) => {
	const form = await request.formData();
	const site = String(form.get('site') ?? '');
	if (locals.sites.some((s) => s.name === site)) {
		cookies.set(siteCookie, site, {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: url.protocol === 'https:',
			maxAge: 365 * 86_400,
		});
	}
	// back to where the user was, on this origin only; the entry of another site may not exist, so go to its list
	const back = String(form.get('back') ?? '/');
	// a browser reads `\` as `/` and drops tabs and newlines, so those can name another origin too
	redirect(303, back.startsWith('/') && !/^\/[/\\]|[\t\r\n]/.test(back) ? back : '/');
};
