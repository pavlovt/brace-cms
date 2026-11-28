import { CMS_API_URL } from '$app/env/private';
import { error } from '@sveltejs/kit';
import type { Collection, Issues } from '@brace-cms/schema';
import { m } from '#lib/paraglide/messages.js';

export const apiUrl = () => CMS_API_URL;

export type Doc = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string };
export type ListResult = { docs: Doc[]; total: number; page: number; limit: number };

type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; issues?: Issues };

/**
 * Calls the content API. A network failure becomes a 503 error page.
 *
 * Uses the global fetch, not SvelteKit's event.fetch: when the API shares the admin's
 * origin (the brace-cms command serves both), event.fetch would route the call to the
 * admin itself instead of over HTTP.
 */
export async function api<T>(
	path: string,
	init?: { method?: string; body?: unknown },
): Promise<ApiResult<T>> {
	let res: Response;
	try {
		res = await fetch(apiUrl() + path, {
			method: init?.method ?? 'GET',
			headers: init?.body === undefined ? {} : { 'content-type': 'application/json' },
			body: init?.body === undefined ? undefined : JSON.stringify(init.body),
		});
	} catch {
		error(503, m.api_unreachable({ url: apiUrl() }));
	}
	if (res.status === 204) return { ok: true, data: undefined as T };
	const body = await res.json();
	if (res.ok) return { ok: true, data: body as T };
	return { ok: false, status: res.status, issues: body.issues };
}

/** Like api(), but any failure becomes an error page. */
export async function apiOrError<T>(path: string): Promise<T> {
	const result = await api<T>(path);
	if (!result.ok) error(result.status, result.status === 404 ? m.not_found() : `API error ${result.status}`);
	return result.data;
}

export function findCollection(collections: Collection[], slug: string): Collection {
	const collection = collections.find((c) => c.slug === slug);
	if (!collection) error(404, m.not_found());
	return collection;
}
