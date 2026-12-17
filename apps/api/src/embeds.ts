// Embed fields and rich text embed nodes: a pasted link is looked up with the provider's oEmbed when
// it is saved, so a site renders it without calling out.
import {
	cleanEmbed,
	embedProvider,
	rowFields,
	type Collection,
	type Embed,
	type EmbedProvider,
	type Field,
	type Issues,
} from '@brace-cms/schema';
import { safeFetch, type SafeInit } from './safe-fetch.ts';

const timeout = 5000;
const maxAnswer = 200_000;
/** How many new links one save may look up. */
const maxLookups = 20;

const endpoints: Record<Exclude<EmbedProvider, 'mastodon'>, string> = {
	youtube: 'https://www.youtube.com/oembed',
	vimeo: 'https://vimeo.com/api/oembed.json',
	bluesky: 'https://embed.bsky.app/oembed',
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** What to store for one embed value; undefined leaves it as it is. */
type OnEmbed = (value: unknown, path: string) => Promise<Embed | undefined>;

/**
 * Calls `onEmbed` for every embed field and rich text embed node of a document, and puts what it
 * gives in place. Only those: a `json` field may hold anything, shaped like an embed or not.
 */
async function eachEmbed(fields: Field[], doc: Record<string, unknown>, onEmbed: OnEmbed) {
	const text = async (node: unknown, path: string, depth = 0): Promise<void> => {
		if (!isObject(node) || depth > 40) return;
		if (node.type === 'embed') {
			const embed = await onEmbed(node.attrs, path);
			if (embed) node.attrs = embed;
		}
		if (Array.isArray(node.content)) for (const child of node.content) await text(child, path, depth + 1);
	};

	const one = async (field: Field, holder: Record<string, unknown>, key: string, path: string) => {
		const value = holder[key];
		if (value === undefined || value === null) return;
		if (field.type === 'embed') {
			if (value === '') holder[key] = null;
			else holder[key] = (await onEmbed(value, path)) ?? value;
		} else if (field.type === 'richText') await text(value, path);
		else if (field.type === 'group' && isObject(value)) await visit(field.fields, value, `${path}.`);
		else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			for (const [i, row] of value.entries()) {
				const inside = isObject(row) ? rowFields(field, row) : undefined;
				if (inside) await visit(inside, row as Record<string, unknown>, `${path}.${i}.`);
			}
		}
	};

	const visit = async (list: Field[], values: Record<string, unknown>, prefix: string) => {
		for (const field of list) {
			const path = prefix + field.name;
			const value = values[field.name];
			if (field.localized && isObject(value)) {
				for (const code of Object.keys(value)) await one(field, value, code, `${path}.${code}`);
			} else await one(field, values, field.name, path);
		}
	};

	await visit(fields, doc, '');
}

/** `allowPrivate` lets a Mastodon server be at a private address, as `webhooks.allowPrivate` says. */
export function createEmbeds({
	mastodon,
	fetchFn,
	allowPrivate = false,
}: {
	mastodon: string[];
	fetchFn?: typeof fetch;
	allowPrivate?: boolean;
}) {
	const send =
		fetchFn ?? ((url: string, init: SafeInit) => safeFetch(url, { ...init, allowPrivate, maxBytes: maxAnswer }));
	async function lookUp(url: string, provider: EmbedProvider): Promise<Embed> {
		const endpoint = provider === 'mastodon' ? `https://${new URL(url).hostname}/api/oembed` : endpoints[provider];
		const res = await send(`${endpoint}?format=json&url=${encodeURIComponent(url)}`, {
			signal: AbortSignal.timeout(timeout),
			redirect: 'error',
			headers: { accept: 'application/json' },
		});
		if (!res.ok) {
			await res.body?.cancel(); // or the socket stays open until the timeout
			throw new Error(`it answered ${res.status}`);
		}
		const text = await res.text();
		if (text.length > maxAnswer) throw new Error('its answer is too large');
		const answer = JSON.parse(text) as Record<string, unknown>;
		const embed = cleanEmbed({
			url,
			provider,
			// a post has no title of its own
			title: typeof answer.title === 'string' ? answer.title : String(answer.author_name ?? url),
			html: answer.html,
			author: answer.author_name,
			thumbnail: answer.thumbnail_url,
			width: answer.width,
			height: answer.height,
		});
		if (!embed) throw new Error('it gave no embed code');
		return embed;
	}

	/**
	 * Replaces every embed in the values sent, in place, with what is stored for its link: a link,
	 * or `{ url }`, is looked up. Whatever else was sent with a link is dropped, as only the
	 * provider says what its embed code is. `current` is the entry before the change.
	 */
	return async function resolve(collection: Collection, input: unknown, current: unknown): Promise<Issues> {
		const issues: Issues = {};
		if (!isObject(input)) return issues;
		// the entry's own embeds: only these are taken without asking again
		const known = new Map<string, Embed>();
		if (isObject(current)) {
			await eachEmbed(collection.fields, structuredClone(current), async (value) => {
				const embed = cleanEmbed(value);
				if (embed) known.set(embed.url, embed);
				return undefined;
			});
		}
		let lookups = 0;

		const embedOf = async (value: unknown, path: string): Promise<Embed | undefined> => {
			const url =
				typeof value === 'string'
					? value.trim()
					: isObject(value) && typeof value.url === 'string'
						? value.url.trim()
						: '';
			const stored = known.get(url);
			if (stored) return stored;
			const provider = embedProvider(url, mastodon);
			if (!provider) {
				(issues[path] ??= []).push('Must be a YouTube, Vimeo, Bluesky or Mastodon link');
				return undefined;
			}
			if (++lookups > maxLookups) {
				(issues[path] ??= []).push(`At most ${maxLookups} new embeds in one save`);
				return undefined;
			}
			try {
				const embed = await lookUp(url, provider);
				known.set(url, embed);
				return embed;
			} catch (e) {
				(issues[path] ??= []).push(`Could not look the link up: ${(e as Error).message}`);
				return undefined;
			}
		};

		await eachEmbed(collection.fields, input, embedOf);
		return issues;
	};
}
