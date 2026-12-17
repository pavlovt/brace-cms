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
	youtube: [
		['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'],
		/^\/(watch$|shorts\/[\w-]+|live\/[\w-]+|[\w-]{11}$)/,
	],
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

const escapeAttr = (text: string) =>
	text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');

/** The address of the provider's player or post page for an embed, built from its link, or null. */
function frameSrc({ url, provider, html }: Embed, mastodon: string[]): string | null {
	if (!URL.canParse(url)) return null;
	const link = new URL(url);
	if (link.protocol !== 'https:' || link.username || link.password || link.port) return null;
	const path = link.pathname;
	switch (provider) {
		case 'youtube': {
			const id =
				link.hostname === 'youtu.be'
					? path.slice(1)
					: path === '/watch'
						? link.searchParams.get('v')
						: path.split('/').filter(Boolean).at(-1);
			return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/embed/${id}` : null;
		}
		case 'vimeo': {
			// an unlisted video needs the hash the provider's code (or the link) carries
			const fromCode = /src="https:\/\/player\.vimeo\.com\/video\/(\d+)(?:\?(?:[^"]*?&(?:amp;)?)?h=([0-9a-f]+))?/i.exec(
				html,
			);
			const fromLink = /^\/(\d+)(?:\/([0-9a-f]+))?\/?$/i.exec(path);
			const [, id, hash] = fromCode ?? fromLink ?? [];
			if (!id || (fromCode && fromLink && fromCode[1] !== fromLink[1])) return null;
			return `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ''}`;
		}
		case 'bluesky': {
			// the player needs the account's DID, which only the provider's code has when the link names a handle
			const post = /^\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)$/.exec(path)?.[2];
			const uri =
				/data-bluesky-uri="at:\/\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9]+)"/.exec(html);
			if (!post || !uri || uri[2] !== post) return null;
			return `https://embed.bsky.app/embed/${uri[1]}/app.bsky.feed.post/${post}`;
		}
		case 'mastodon': {
			const match = /^\/(@[\w.-]+(?:@[\w.-]+)?)\/(\d+)$/.exec(path);
			// the server is named by the link, so only one the site lists (`embeds.mastodon`) gets a frame
			return match && mastodon.includes(link.hostname)
				? `https://${link.hostname}/${match[1]}/${match[2]}/embed`
				: null;
		}
		default:
			return null;
	}
}

const videoProviders = new Set<EmbedProvider>(['youtube', 'vimeo']);

/**
 * An `<iframe>` for an embed, or null when one can't be built. brace-cms builds it from the stored
 * link for each provider's own host, with fixed attributes, and never writes the provider's code
 * itself, so stored code can't run a script on the page. A Mastodon post gets a frame only when its
 * server is in `mastodon`, the list of `embeds.mastodon` in the config.
 */
export function embedFrame(embed: Embed, { mastodon = [] }: { mastodon?: string[] } = {}): string | null {
	const src = frameSrc(embed, mastodon);
	if (!src) return null;
	const size = (name: string, value: number | undefined) =>
		Number.isInteger(value) && value! > 0 && value! <= 10_000 ? ` ${name}="${value}"` : '';
	const video = videoProviders.has(embed.provider);
	// a Mastodon server is named by the link, so it could be the page's own site: its frame gets no
	// same-origin rights
	const sandbox =
		embed.provider === 'mastodon'
			? 'allow-scripts allow-popups allow-popups-to-escape-sandbox'
			: 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation';
	return (
		`<iframe src="${escapeAttr(src)}" title="${escapeAttr(embed.title)}"${size('width', embed.width)}${size('height', embed.height)}` +
		` loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="${sandbox}"` +
		(video ? ' allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen' : '') +
		'></iframe>'
	);
}

/** A stored embed with only its known keys, or null when the value isn't one. */
export function cleanEmbed(value: unknown): Embed | null {
	if (typeof value !== 'object' || value === null) return null;
	const { url, provider, title, html, author, thumbnail, width, height } = value as Record<string, unknown>;
	const https = (link: unknown): link is string =>
		typeof link === 'string' && link.length <= 2000 && /^https:\/\//.test(link);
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
