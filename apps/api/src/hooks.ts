import type { AccessDoc, Config, HookContext } from '@brace-cms/schema';

/** Thrown by `cancel(reason)` in a before hook. */
export class Cancel extends Error {}

/**
 * Runs a hook with a time limit. The signal is aborted when the time is up, and also once the hook
 * has returned, so its `ctx` can't be used afterwards.
 */
export async function runHook(
	timeoutMs: number,
	fn: (signal: AbortSignal) => unknown,
): Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error(`timed out after ${timeoutMs} ms`));
		}, timeoutMs);
	});
	try {
		return { ok: true, value: await Promise.race([Promise.resolve().then(() => fn(controller.signal)), timeout]) };
	} catch (error) {
		return { ok: false, error };
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/** How deep changes made through `ctx` may set off further hooks. */
export const maxDepth = 5;

/**
 * What a hook or endpoint reaches the CMS through. Every call is a request to the API itself, made
 * in the process, so it goes through the same validation, hooks, versions and webhooks as any other.
 */
export function createContext({
	call,
	config,
	name,
	site,
	signal,
	depth,
}: {
	call: (path: string, init: RequestInit) => Promise<Response>;
	config: Config;
	/** Who is calling, for errors. */
	name: string;
	site: string | null;
	signal: AbortSignal;
	depth: number;
}): HookContext {
	const check = () => {
		if (signal.aborted) throw new Error(`${name} used ctx after it finished or timed out`);
		if (depth > maxDepth) {
			throw new Error(
				`hooks nested more than ${maxDepth} deep at ${name}; a hook probably changes the entry it runs for. Return data from beforeChange instead`,
			);
		}
	};

	type Query = Record<string, string | number | undefined>;
	const request = async (method: string, path: string, query: Query = {}, body?: unknown) => {
		check();
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
		const url = params.size ? `${path}?${params}` : path;
		const res = await call(url, {
			method,
			headers: body === undefined ? {} : { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		if (res.status === 204) return undefined;
		const answer = await res.json();
		if (res.status === 404 && method === 'GET') return null;
		if (!res.ok) throw Object.assign(new Error(`${method} ${url}: ${res.status} ${JSON.stringify(answer)}`), { status: res.status, body: answer });
		return answer;
	};

	/** The query of a call about entries: the site, and localized fields as maps. */
	const entryQuery = (o: { site?: string }, extra: Query = {}): Query => ({
		site: o.site ?? site ?? undefined,
		locale: config.localization ? 'all' : undefined,
		...extra,
	});
	const pathOf = (collection: string, id: string) =>
		config.collections.find((c) => c.slug === collection)?.single ? `/api/${collection}` : `/api/${collection}/${encodeURIComponent(id)}`;
	const flag = (on: boolean | undefined) => (on ? 1 : undefined);

	return {
		content: {
			get: async (collection, id, o = {}) => (await request('GET', pathOf(collection, id), entryQuery(o, { draft: flag(o.draft) }))) as AccessDoc | null,
			list: async (collection, o = {}) => {
				const where: Query = {};
				for (const [field, conditions] of Object.entries(o.where ?? {})) {
					for (const [op, value] of Object.entries(conditions)) where[`where[${field}][${op}]`] = String(value);
				}
				const query = entryQuery(o, { draft: flag(o.draft), sort: o.sort, limit: o.limit, page: o.page, ...where });
				return (await request('GET', `/api/${collection}`, query)) as { docs: AccessDoc[]; total: number; page: number; limit: number };
			},
			create: async (collection, data, o = {}) => {
				const single = config.collections.find((c) => c.slug === collection)?.single;
				return (await request(single ? 'PATCH' : 'POST', `/api/${collection}`, entryQuery(o, { publish: flag(o.publish) }), data)) as AccessDoc;
			},
			update: async (collection, id, data, o = {}) =>
				(await request('PATCH', pathOf(collection, id), entryQuery(o, { publish: flag(o.publish) }), data)) as AccessDoc,
			publish: async (collection, id, o = {}) => (await request('POST', `${pathOf(collection, id)}/publish`, entryQuery(o))) as AccessDoc,
			unpublish: async (collection, id, o = {}) => (await request('POST', `${pathOf(collection, id)}/unpublish`, entryQuery(o))) as AccessDoc,
			delete: async (collection, id, o = {}) => void (await request('DELETE', pathOf(collection, id), entryQuery(o))),
		},
		media: {
			get: async (id) => (await request('GET', `/api/media/${encodeURIComponent(id)}`, { site: site ?? undefined })) as Record<string, unknown> | null,
			list: async (o = {}) =>
				(await request('GET', '/api/media', { site: site ?? undefined, limit: o.limit, page: o.page })) as {
					docs: Record<string, unknown>[];
					total: number;
					page: number;
					limit: number;
				},
		},
		fetch: async (input, init) => {
			check();
			return globalThis.fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
		},
	};
}
