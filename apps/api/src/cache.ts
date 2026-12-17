/** What a CDN may be told to purge by: a tag is a header token, so only these characters. */
export const tagPattern = /^[A-Za-z0-9:_.\-]{1,200}$/;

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
	if (Buffer.byteLength([...kept, 'brace'].join(',')) > maxHeaderBytes) kept = kept.filter((tag) => !tag.startsWith('entry:'));
	kept.push('brace');
	return { 'cache-tag': kept.join(','), 'surrogate-key': kept.join(' ') };
}
