import { error, isHttpError, redirect } from '@sveltejs/kit';
import { sequence, type Handle } from '@sveltejs/kit/hooks';
import { deLocalizeUrl, getTextDirection, localizeHref } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { api, sessionCookie, siteCookie } from '#lib/server/api.js';

const handleParaglide: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ request, locale }) => {
		return resolve(
			{ ...event, request },
			{
				transformPageChunk: ({ html }) =>
					html.replace('%paraglide.lang%', locale).replace('%paraglide.dir%', getTextDirection(locale)),
			},
		);
	});

/** Pages that work without a session. */
const publicPaths = new Set(['/login', '/login/link', '/reset', '/setup']);
const isPublic = (path: string) =>
	publicPaths.has(path) ||
	path.startsWith('/invite/') ||
	path.startsWith('/login/oauth/') ||
	path.startsWith('/auth-api/passkey/');

const handleAuth: Handle = async ({ event, resolve }) => {
	event.locals.token = event.cookies.get(sessionCookie) ?? null;
	event.locals.user = null;
	event.locals.outside = false;
	event.locals.twoFactorSetup = false;
	event.locals.permissions = null;
	event.locals.sites = [];
	event.locals.site = null;
	event.locals.apiError = null;
	event.locals.builder = false;
	event.locals.visitors = false;
	event.locals.ai = null;
	event.locals.shop = null;
	event.locals.links = [];
	// the config's colours, as CSS
	let theme = '';
	const path = deLocalizeUrl(event.url).pathname;

	try {
		// without a session, an outside login may still know who this is
		const status = event.locals.token
			? null
			: await api<{ setupRequired: boolean; outside?: boolean; theme?: string }>('/api/auth/status');
		if (status?.ok) theme = status.data.theme ?? '';
		if (event.locals.token || (status?.ok && status.data.outside)) {
			const me = await api<{
				user: App.Locals['user'];
				permissions: App.Locals['permissions'];
				sites?: App.Locals['sites'];
				twoFactor: { enabled: boolean; required: boolean };
				outside?: boolean;
				builder?: boolean;
				visitors?: boolean;
				ai?: App.Locals['ai'];
				shop?: App.Locals['shop'];
				links?: App.Locals['links'];
				theme?: string;
			}>('/api/auth/me');
			if (me.ok) {
				event.locals.user = me.data.user;
				event.locals.builder = me.data.builder ?? false;
				event.locals.visitors = me.data.visitors ?? false;
				event.locals.ai = me.data.ai ?? null;
				event.locals.shop = me.data.shop ?? null;
				event.locals.links = me.data.links ?? [];
				theme = me.data.theme ?? theme;
				event.locals.outside = me.data.outside ?? false;
				event.locals.twoFactorSetup = me.data.twoFactor.required && !me.data.twoFactor.enabled;
				event.locals.permissions = me.data.permissions;
				event.locals.sites = me.data.sites ?? [];
				// the site last chosen, if the user still works in it, else the first one
				const chosen = event.cookies.get(siteCookie);
				event.locals.site =
					event.locals.sites.find((s) => s.name === chosen)?.name ?? event.locals.sites[0]?.name ?? null;
			} else if (me.status === 401) {
				if (event.locals.token) event.cookies.delete(sessionCookie, { path: '/' });
			} else if (me.status === 429 || me.status >= 500) {
				// the API could not answer, which says nothing about the session
				error(me.status, `API error ${me.status}`);
			}
		}
		if (!event.locals.user && !isPublic(path)) {
			const status = await api<{ setupRequired: boolean }>('/api/auth/status');
			redirect(303, localizeHref(status.ok && status.data.setupRequired ? '/setup' : '/login'));
		}
		// until it is set up, the API answers nothing else, so every page goes to the account page
		if (event.locals.twoFactorSetup && event.request.method === 'GET' && path !== '/account') {
			redirect(303, localizeHref('/account'));
		}
	} catch (e) {
		// the API is down or failed; the layout shows that instead of the page
		if (!isHttpError(e)) throw e;
		event.locals.apiError = e.body.message;
	}
	// the API checked the config, so nothing in it can end the style element
	return resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%brace.theme%', () => (theme ? `<style>${theme}</style>` : '')),
	});
};

/**
 * The admin is never framed by another site, sends no address to one, and no answer is read as
 * another type. Live preview frames the site from the admin, which these don't limit.
 */
const securityHeaders = {
	'x-frame-options': 'SAMEORIGIN',
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'same-origin',
};
const handleHeaders: Handle = async ({ event, resolve }) => {
	let response = await resolve(event);
	// an answer passed on from fetch() has headers that can't be changed
	try {
		for (const [name, value] of Object.entries(securityHeaders)) response.headers.set(name, value);
	} catch {
		response = new Response(response.body, response);
		for (const [name, value] of Object.entries(securityHeaders)) response.headers.set(name, value);
	}
	return response;
};

export const handle: Handle = sequence(handleHeaders, handleParaglide, handleAuth);
