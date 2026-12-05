/** The providers an `embed` field or node takes. */
export const embedProviders = ['youtube', 'vimeo', 'bluesky', 'mastodon'] as const;
export type EmbedProvider = (typeof embedProviders)[number];

/**
 * What is stored for a pasted link: what the provider said about it, asked when it was saved. `html`
 * is the provider's own embed code.
 */
export type Embed = {
	url: string;
	provider: EmbedProvider;
	title: string;
	html: string;
	author?: string;
	thumbnail?: string;
	width?: number;
	height?: number;
};

const patterns: Record<Exclude<EmbedProvider, 'mastodon'>, [hosts: string[], path: RegExp]> = {
	youtube: [['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'], /^\/(watch$|shorts\/[\w-]+|live\/[\w-]+|[\w-]{11}$)/],
	vimeo: [['vimeo.com', 'www.vimeo.com'], /^\/\d+/],
	bluesky: [['bsky.app'], /^\/profile\/[^/]+\/post\/\w+/],
};

/** The provider of a link, or null when it isn't one that can be embedded. */
export function embedProvider(link: string, mastodon: string[] = []): EmbedProvider | null {
	if (link.length > 2000 || !URL.canParse(link)) return null;
	const url = new URL(link);
	if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
	for (const [name, [hosts, path]] of Object.entries(patterns)) {
		if (hosts.includes(url.hostname) && path.test(url.pathname)) return name as EmbedProvider;
	}
	return mastodon.includes(url.hostname) && /^\/@[^/]+\/\d+/.test(url.pathname) ? 'mastodon' : null;
}

/** A stored embed with only its known keys, or null when the value isn't one. */
export function cleanEmbed(value: unknown): Embed | null {
	if (typeof value !== 'object' || value === null) return null;
	const { url, provider, title, html, author, thumbnail, width, height } = value as Record<string, unknown>;
	const https = (link: unknown): link is string => typeof link === 'string' && link.length <= 2000 && /^https:\/\//.test(link);
	if (!https(url) || !embedProviders.includes(provider as EmbedProvider)) return null;
	if (typeof title !== 'string' || typeof html !== 'string') return null;
	return {
		url,
		provider: provider as EmbedProvider,
		title,
		html,
		...(typeof author === 'string' ? { author } : {}),
		...(https(thumbnail) ? { thumbnail } : {}),
		...(typeof width === 'number' ? { width } : {}),
		...(typeof height === 'number' ? { height } : {}),
	};
}
