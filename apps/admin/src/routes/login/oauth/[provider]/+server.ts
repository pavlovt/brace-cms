import { redirect } from '@sveltejs/kit';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** Where the login page's provider buttons lead: asks the API to start, keeps the binding, and sends the browser to the provider. */
export const GET: RequestHandler = async ({ params, cookies, url }) => {
	const started = await api<{ url: string; binding: string }>(
		`/api/auth/oauth/${encodeURIComponent(params.provider)}/start`,
		{ method: 'POST', body: {} },
	);
	if (!started.ok) redirect(303, `${localizeHref('/login')}?error=oauth`);
	// kept on this origin only: it ties the answer to this browser, so a link someone else started can't sign you in as them
	cookies.set('brace_oauth', started.data.binding, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 600,
	});
	// the provider's address, as the API made it; SvelteKit refuses other sites unless told
	redirect(303, started.data.url, { external: true });
};
