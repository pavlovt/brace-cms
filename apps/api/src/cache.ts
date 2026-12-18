import type { CachePurge, Config } from '@brace-cms/schema';
import type { CustomRequest } from './webhooks.ts';

/** What a CDN may be told to purge by: a tag is a header token, so only these characters. */
export const tagPattern = /^[A-Za-z0-9:_.\-]{1,200}$/;

/** The tag on every read of a collection. */
export const collectionTag = (slug: string) => `collection:${slug}`;
/** The tag on a list of a collection, which any entry joining or leaving it changes. */
export const listTag = (slug: string) => `list:${slug}`;
/** The tag of an entry, on every read that has it in its body. */
export const entryTag = (slug: string, id: string) => `entry:${slug}:${id}`;

/** The most a `Cache-Tag` header may weigh before the per-entry tags are left out (CDNs refuse long ones). */
const maxHeaderBytes = 8000;

/**
 * The cache tag headers of a public cached response: `Cache-Tag` (comma separated, Cloudflare) and
 * `Surrogate-Key` (space separated, Fastly). `brace` is always there, so that everything can be purged at once.
 * A tag that isn't a safe header token is dropped. When the header would be too long the `entry:` tags go and
 * the `collection:` and `list:` ones stay, which purge more but still cover every entry.
 */
export function tagHeaders(tags: Set<string>): { 'cache-tag': string; 'surrogate-key': string } {
	let kept = [...tags].filter((tag) => tagPattern.test(tag) && tag !== 'brace');
	if (Buffer.byteLength([...kept, 'brace'].join(',')) > maxHeaderBytes)
		kept = kept.filter((tag) => !tag.startsWith('entry:'));
	kept.push('brace');
	return { 'cache-tag': kept.join(','), 'surrogate-key': kept.join(' ') };
}

/** The event of a purge's delivery, in the webhooks' queue and log. */
export const purgeEvent = 'cache.purge';

type Env = Record<string, string | undefined>;
export type PurgeRequest = { url: string; method: string; headers: Record<string, string>; body: string | undefined };

/** How many tags one request carries: Fastly takes 256; Cloudflare 100 now, 30 on older plans, so 30. */
const tagsPerRequest = (purge: CachePurge) =>
	purge.provider === 'cloudflare' ? 30 : purge.provider === 'fastly' ? 256 : (purge.tagsPerRequest ?? 100);

/** A variable's value; an error names the variable only, since its message is stored with the try. */
function fromEnv(env: Env, name: string) {
	const value = env[name];
	if (!value) throw new Error(`The environment variable ${name} is not set`);
	if (/[^\t\x20-\x7e]/.test(value))
		throw new Error(`The environment variable ${name} has a character a header can't hold`);
	return value;
}

/** The one request that purges these tags. */
function purgeRequest(purge: CachePurge, tags: string[], env: Env): PurgeRequest {
	const json = { 'content-type': 'application/json' };
	if (purge.provider === 'cloudflare') {
		const token = fromEnv(env, purge.tokenEnv ?? 'CLOUDFLARE_API_TOKEN');
		return {
			url: `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(purge.zoneId)}/purge_cache`,
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, ...json },
			body: JSON.stringify({ tags }),
		};
	}
	if (purge.provider === 'fastly') {
		const token = fromEnv(env, purge.tokenEnv ?? 'FASTLY_API_TOKEN');
		// the keys go in the body rather than a `Surrogate-Key` header, which 256 long keys would make too long
		return {
			url: `https://api.fastly.com/service/${encodeURIComponent(purge.serviceId)}/purge`,
			method: 'POST',
			headers: { 'fastly-key': token, ...json, accept: 'application/json' },
			body: JSON.stringify({ surrogate_keys: tags }),
		};
	}
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(purge.headers ?? {})) {
		// `{tags}` in a header is space separated, as Varnish's xkey and Fastly's Surrogate-Key read it
		headers[name] = value.replace(/\{env:([A-Z_][A-Z0-9_]*)\}|\{tags\}/g, (_, variable?: string) =>
			variable ? fromEnv(env, variable) : tags.join(' '),
		);
	}
	if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) Object.assign(headers, json);
	// one pass, so nothing put in is replaced again
	const body =
		purge.body?.replace(/\{tags\}|\{tagsJson\}/g, (m) => (m === '{tags}' ? tags.join(',') : JSON.stringify(tags))) ??
		JSON.stringify({ tags });
	return { url: purge.url, method: (purge.method ?? 'POST').toUpperCase(), headers, body };
}

/**
 * The requests that purge these tags at the CDN, as many as its limit per request needs. Credentials come from
 * `env` now; a missing variable throws an error that names it.
 */
export function purgeRequests(purge: CachePurge, tags: string[], env: Env = process.env): PurgeRequest[] {
	const size = tagsPerRequest(purge);
	const requests: PurgeRequest[] = [];
	for (let i = 0; i < tags.length; i += size) requests.push(purgeRequest(purge, tags.slice(i, i + size), env));
	return requests;
}

/**
 * A harmless request that tells whether the purge target answers and takes the credentials, for `brace-cms doctor`:
 * a read of the Cloudflare zone or the Fastly service with the token, or a HEAD of the URL with the configured
 * headers. Never a purge. A missing variable throws an error that names it.
 */
export function purgeCheckRequest(purge: CachePurge, env: Env = process.env): Omit<PurgeRequest, 'body'> {
	if (purge.provider === 'cloudflare') {
		const token = fromEnv(env, purge.tokenEnv ?? 'CLOUDFLARE_API_TOKEN');
		return {
			url: `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(purge.zoneId)}`,
			method: 'GET',
			headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
		};
	}
	if (purge.provider === 'fastly') {
		const token = fromEnv(env, purge.tokenEnv ?? 'FASTLY_API_TOKEN');
		return {
			url: `https://api.fastly.com/service/${encodeURIComponent(purge.serviceId)}`,
			method: 'GET',
			headers: { 'fastly-key': token, accept: 'application/json' },
		};
	}
	// the headers as a purge sends them, with no tags: a `{tags}` in one becomes empty
	const { url, headers } = purgeRequest(purge, [], env);
	return { url, method: 'HEAD', headers };
}

/**
 * Makes the request of a purge's delivery when it is sent, for `createWebhooks({ custom })`, so the token is read
 * from `env` then and is never stored. Without a purge config a purge left in the queue fails.
 */
export function purgeSender(purge: CachePurge | undefined, env: Env = process.env): CustomRequest {
	return ({ event, payload }) => {
		if (event !== purgeEvent) return undefined;
		if (!purge) throw new Error('No cache purge is configured');
		const { tags } = JSON.parse(payload) as { tags?: unknown };
		if (!Array.isArray(tags)) throw new Error('The purge has no tags');
		const { url, method, headers, body } = purgeRequest(
			purge,
			tags.filter((tag) => typeof tag === 'string' && tagPattern.test(tag)),
			env,
		);
		// an address of your own may be on this machine or the intranet, such as Varnish
		return { url, init: { method, headers, body }, allowPrivate: purge.provider === 'url' };
	};
}

/**
 * Purging: `purge(tags, owner)` queues one delivery per request the CDN needs, with the event `cache.purge`, the
 * owner in place of a webhook and the tags as the payload, and returns their numbers. The webhooks' queue sends
 * them, retrying and logging like any delivery. Duplicate tags and tags that aren't safe header tokens are left
 * out; without `cache.purge` in the config nothing is queued.
 */
export function createPurger({
	webhooks,
	config,
}: {
	webhooks: { enqueueCustom(owner: string, event: string, payload: unknown): number };
	config: Pick<Config, 'cache'>;
}) {
	const purge = config.cache?.purge;
	return function purgeTags(tags: string[], owner = 'cache-purge'): number[] {
		if (!purge) return [];
		const kept = [...new Set(tags)].filter((tag) => tagPattern.test(tag));
		const size = tagsPerRequest(purge);
		const ids: number[] = [];
		for (let i = 0; i < kept.length; i += size)
			ids.push(webhooks.enqueueCustom(owner, purgeEvent, { tags: kept.slice(i, i + size) }));
		return ids;
	};
}
