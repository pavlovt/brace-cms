import { CMS_API_URL } from '$app/env/private';
import { getRequestEvent } from '$app/server';
import { error, json, redirect, type Cookies } from '@sveltejs/kit';
import type { Client } from 'torioki';
import { eventClient } from 'torioki/sveltekit';
import type { Collection, Issues } from '@brace-cms/schema';
import { localizeIssues } from '#lib/issues.ts';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';

export const apiUrl = () => CMS_API_URL;

export type Doc = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string };
export type ListResult = { docs: Doc[]; total: number; page: number; limit: number };

type ApiResult<T> =
	/** `etag`: the version of a draft that was read or written, to send back as If-Match. */
	{ ok: true; data: T; etag?: string } | { ok: false; status: number; issues?: Issues; body: Record<string, unknown> };

export const sessionCookie = 'brace_session';
export const siteCookie = 'brace_site';
/** Holds what the password step of a two-factor login hands to the code step. */
export const loginCookie = 'brace_login';

/** Adds the site being edited to an API path. */
export const withSite = (path: string, site: string | null) =>
	site === null ? path : `${path}${path.includes('?') ? '&' : '?'}site=${encodeURIComponent(site)}`;

/** Keeps the API's session token in an http-only cookie on the admin's origin. */
export function setSessionCookie(cookies: Cookies, url: URL, token: string) {
	cookies.set(sessionCookie, token, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		// set from the request: `brace-cms` serves plain http on any host, where a secure cookie is dropped
		secure: url.protocol === 'https:',
		maxAge: 30 * 86_400,
	});
}

export function setLoginCookie(cookies: Cookies, url: URL, ticket: string) {
	cookies.set(loginCookie, ticket, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 300,
	});
}

/**
 * Who the API is really talking to, for its audit log: the browser's address and user agent. The
 * API trusts the address only from a loopback address, as when `brace-cms` runs both.
 */
export function clientHeaders(): Record<string, string> {
	const event = getRequestEvent();
	const headers: Record<string, string> = {};
	try {
		headers['x-forwarded-for'] = event.getClientAddress();
	} catch {
		// an adapter that can't tell
	}
	const agent = event.request.headers.get('user-agent');
	if (agent) headers['user-agent'] = agent;
	return headers;
}

// what describes the connection between the browser and the admin, or the browser's own origin
const ownHeaders =
	/^(host|connection|keep-alive|content-length|content-type|transfer-encoding|upgrade|expect|te|accept|accept-encoding|authorization|origin|referer|x-forwarded-for|x-forwarded-host|x-forwarded-proto|sec-.*)$/i;

/**
 * The headers of a call to the API for the current request: the session token, who the browser is,
 * and what the browser sent, where an outside login (`auth.resolveUser`) finds who signed in.
 */
export function authHeaders(): Record<string, string> {
	const event = getRequestEvent();
	const { token } = event.locals;
	return {
		...Object.fromEntries([...event.request.headers].filter(([name]) => !ownHeaders.test(name))),
		...clientHeaders(),
		...(token ? { authorization: `Bearer ${token}` } : {}),
	};
}

/**
 * `fetch` for a call to the API: when `brace-cms` serves both, the API's handler is called in process, with no
 * HTTP in between; otherwise it is a plain `fetch` to `apiUrl()`.
 */
export const apiFetch = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
	const handle = (globalThis as Record<symbol, unknown>)[Symbol.for('brace-cms.api')] as
		| ((req: Request) => Response | Promise<Response>)
		| undefined;
	return handle ? Promise.resolve(handle(new Request(url, init))) : fetch(url, init);
};

// by `locals`, which is one object for a request and another for the next
const clients = new WeakMap<App.Locals, Client>();

/**
 * The client of the current request. It is never kept for a second request, so no visitor is given what was fetched
 * for another. Calls of it that ask the same at the same time make one request. Nothing is answered from memory
 * (`staleTime` is 0), and a write drops all of it.
 */
function requestClient(): Client {
	const event = getRequestEvent();
	let client = clients.get(event.locals);
	if (!client) {
		// `apiFetch`, not the event's `fetch`: see `api()`
		client = eventClient(event, { fetch: apiFetch, cache: { vary: ['authorization'] }, invalidates: ['/'] });
		clients.set(event.locals, client);
	}
	return client;
}

/**
 * Passes an answer of the API on to the browser. One that is not JSON, such as a proxy's error page, keeps its
 * status when it failed, and is a 502 when it says all is well.
 */
export async function relay(res: Response): Promise<Response> {
	const body = await res.json().catch(() => undefined);
	if (body !== undefined) return json(body, { status: res.status });
	return json({ error: 'bad_gateway' }, { status: res.ok ? 502 : res.status });
}

/**
 * Calls the content API with the session token of the current request.
 * A network failure becomes a 503 error page.
 *
 * Uses `apiFetch`, not SvelteKit's event.fetch: when the API shares the admin's origin
 * (the brace-cms command serves both), event.fetch would route the call to the admin itself.
 */
export async function api<T>(
	path: string,
	init?: { method?: string; body?: unknown; headers?: Record<string, string> },
): Promise<ApiResult<T>> {
	const { site } = getRequestEvent().locals;
	let res: Response;
	try {
		res = await requestClient().fetch(apiUrl() + withSite(path, site), {
			method: init?.method ?? 'GET',
			headers: {
				...authHeaders(),
				...init?.headers,
				...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
			},
			body: init?.body === undefined ? undefined : JSON.stringify(init.body),
		});
	} catch {
		error(503, m.api_unreachable({ url: apiUrl() }));
	}
	if (res.status === 204) return { ok: true, data: undefined as T };
	// not JSON: a proxy's error page, say, which fails by its status, or is not the API at all
	let body = await res.json().catch(() => undefined);
	if (res.ok) {
		if (body === undefined) error(502, m.api_unreachable({ url: apiUrl() }));
		return { ok: true, data: body as T, etag: res.headers.get('etag') ?? undefined };
	}
	body ??= {};
	return { ok: false, status: res.status, issues: localizeIssues(body.issues, body.details), body };
}

/** What to say when server code of the config stopped a change; undefined for other failures. */
export function serverMessage(body: Record<string, unknown>): string | undefined {
	if (body.error === 'cancelled') return String(body.reason);
	if (body.error === 'conflict') return m.save_conflict();
	// If-Match named a version of the entry that is no longer the current one
	if (body.error === 'stale') return m.entry_stale();
	// a shop order whose stock was put back when it was cancelled stays cancelled
	if (body.error === 'restocked') return m.order_restocked();
	if (body.error !== 'hook_failed') return undefined;
	const hook = String(body.hook);
	return body.saved ? m.hook_failed_kept({ hook }) : m.hook_failed({ hook });
}

/** Like api(), but any failure becomes an error page, and an expired session goes to the login page. */
export async function apiOrError<T>(path: string): Promise<T> {
	const result = await api<T>(path);
	if (!result.ok && result.status === 401) redirect(303, localizeHref('/login'));
	if (!result.ok) error(result.status, result.status === 404 ? m.not_found() : `API error ${result.status}`);
	return result.data;
}

export function findCollection(collections: Collection[], slug: string): Collection {
	const collection = collections.find((c) => c.slug === slug);
	if (!collection) error(404, m.not_found());
	return collection;
}
