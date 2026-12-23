import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, embedFrame, embedProvider, renderRichText } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	embeds: { mastodon: ['social.test'] },
	collections: [
		{
			slug: 'pages',
			fields: [
				{ name: 'video', type: 'embed' },
				{ name: 'body', type: 'richText' },
				{ name: 'rows', type: 'array', fields: [{ name: 'post', type: 'embed' }] },
			],
		},
	],
});

const video = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const answer = {
	title: 'A video',
	author_name: 'Ana',
	html: '<iframe src="x"></iframe>',
	thumbnail_url: 'https://i.test/1.jpg',
	width: 200,
};
const stored = {
	url: video,
	provider: 'youtube',
	title: 'A video',
	html: answer.html,
	author: 'Ana',
	thumbnail: 'https://i.test/1.jpg',
	width: 200,
};

let embedFetch: ReturnType<typeof vi.fn<typeof fetch>>;
let app: Awaited<ReturnType<typeof createApp>>;
let token: string;

const send = async (method: string, path: string, body?: unknown) => {
	const res = await app.request(path, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as any };
};

describe('embeds', () => {
	beforeEach(async () => {
		embedFetch = vi.fn<typeof fetch>(async () => Response.json(answer));
		app = await createApp({ config, db: openDb(':memory:'), embedFetch });
		token = '';
		token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token;
	});

	it('knows the links of its providers', () => {
		expect(embedProvider(video)).toBe('youtube');
		expect(embedProvider('https://youtu.be/dQw4w9WgXcQ')).toBe('youtube');
		expect(embedProvider('https://vimeo.com/123')).toBe('vimeo');
		expect(embedProvider('https://bsky.app/profile/a.bsky.social/post/3k')).toBe('bluesky');
		expect(embedProvider('https://social.test/@ana/109', ['social.test'])).toBe('mastodon');
		for (const link of [
			'http://youtu.be/dQw4w9WgXcQ',
			'https://youtube.com.evil.test/watch',
			'https://social.test/@ana/1',
			'nope',
		]) {
			expect(embedProvider(link), link).toBeNull();
		}
	});

	it('stores what the provider says, not what was sent with the link', async () => {
		const made = await send('POST', '/api/pages', {
			video: { url: video, html: '<script>bad()</script>', title: 'mine' },
		});
		expect(made.status).toBe(201);
		expect(made.body.video).toEqual(stored);
		expect(String(embedFetch.mock.calls[0][0])).toBe(
			`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(video)}`,
		);
	});

	it('asks again only for a new link, in fields, rows and rich text', async () => {
		const body = { type: 'doc', content: [{ type: 'embed', attrs: { url: video, html: 'forged' } }] };
		const made = await send('POST', '/api/pages', { video, body, rows: [{ post: video }] });
		expect(made.body.body.content[0].attrs).toEqual(stored);
		expect(made.body.rows[0].post).toEqual(stored);
		expect(embedFetch).toHaveBeenCalledTimes(1);
		const changed = await send('PATCH', `/api/pages/${made.body.id}`, { video: { ...stored, html: 'forged' } });
		expect(changed.body.video).toEqual(stored);
		expect(embedFetch).toHaveBeenCalledTimes(1);
	});

	it('takes no embed code from a field of another kind', async () => {
		const forged = { ...stored, html: '<script>bad()</script>' };
		const withJson = defineConfig({
			collections: [
				{
					slug: 'pages',
					fields: [
						{ name: 'video', type: 'embed' },
						{ name: 'raw', type: 'json' },
					],
				},
			],
		});
		app = await createApp({ config: withJson, db: openDb(':memory:'), embedFetch });
		token = '';
		token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token;
		const made = await send('POST', '/api/pages', { raw: forged });
		const changed = await send('PATCH', `/api/pages/${made.body.id}`, { video: video });
		expect(changed.body.video).toEqual(stored);
	});

	it('refuses other links, and says when the provider fails', async () => {
		expect((await send('POST', '/api/pages', { video: 'https://evil.test/x' })).body.issues.video[0]).toMatch(
			/Must be/,
		);
		expect(embedFetch).not.toHaveBeenCalled();
		embedFetch.mockResolvedValueOnce(new Response('no', { status: 404 }));
		expect((await send('POST', '/api/pages', { video })).body.issues.video[0]).toMatch(/404/);
		embedFetch.mockResolvedValueOnce(Response.json({ title: 'no code' }));
		expect((await send('POST', '/api/pages', { video })).status).toBe(400);
	});

	it('renders the provider’s code only when asked to', () => {
		const doc = { type: 'doc', content: [{ type: 'embed', attrs: stored }] };
		expect(renderRichText(doc)).toBe(`<p><a href="${video}">A video</a></p>`);
		expect(renderRichText(doc, { embeds: true })).toBe(
			'<div class="embed embed-youtube"><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="A video" width="200"' +
				' loading="lazy" referrerpolicy="strict-origin-when-cross-origin"' +
				' sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"' +
				' allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe></div>',
		);
	});

	it('builds the embed code itself, so stored provider code can’t run a script', () => {
		const render = (attrs: Record<string, unknown>) =>
			renderRichText({ type: 'doc', content: [{ type: 'embed', attrs }] }, { embeds: true, mastodon: ['social.test'] });
		const payloads = [
			'<script>alert(1)</script>',
			'<img src=x onerror="alert(1)">',
			'<iframe src="javascript:alert(1)"></iframe>',
			'<iframe src="https://evil.test/embed/x" onload="alert(1)"></iframe>',
			'<iframe srcdoc="<script>alert(1)</script>"></iframe>',
		];
		for (const html of payloads) {
			for (const provider of ['youtube', 'vimeo', 'bluesky', 'mastodon']) {
				const url = {
					youtube: video,
					vimeo: 'https://vimeo.com/123',
					bluesky: 'https://bsky.app/profile/a.bsky.social/post/3k',
					mastodon: 'https://social.test/@ana/109',
				}[provider];
				const out = render({ ...stored, url, provider, title: '"><script>t()</script>', html });
				expect(out, `${provider} ${html}`).not.toMatch(/<script|onerror|onload|javascript:|srcdoc|evil\.test|<img/i);
			}
		}
		// each provider's iframe comes from its own host, whatever the stored code says
		expect(
			render({
				...stored,
				url: 'https://vimeo.com/123',
				provider: 'vimeo',
				html: '<iframe src="https://player.vimeo.com/video/123?h=abc12&amp;app_id=1"></iframe>',
			}),
		).toContain('src="https://player.vimeo.com/video/123?h=abc12"');
		expect(
			render({
				...stored,
				url: 'https://bsky.app/profile/a.bsky.social/post/3k',
				provider: 'bluesky',
				html: '<blockquote class="bluesky-embed" data-bluesky-uri="at://did:plc:abc123/app.bsky.feed.post/3k"><p>Hi</p></blockquote><script async src="https://embed.bsky.app/static/embed.js"></script>',
			}),
		).toContain('src="https://embed.bsky.app/embed/did:plc:abc123/app.bsky.feed.post/3k"');
		expect(render({ ...stored, url: 'https://social.test/@ana/109', provider: 'mastodon', html: '' })).toContain(
			'src="https://social.test/@ana/109/embed"',
		);
		// a Mastodon server the site doesn't list is a link, never a frame
		const unlisted = { ...stored, url: 'https://evil.test/@ana/109', provider: 'mastodon' as const, html: '' };
		expect(render(unlisted)).toBe('<p><a href="https://evil.test/@ana/109">A video</a></p>');
		expect(
			renderRichText(
				{ type: 'doc', content: [{ type: 'embed', attrs: { ...unlisted, url: 'https://social.test/@ana/109' } }] },
				{ embeds: true },
			),
		).not.toContain('<iframe');
		expect(embedFrame(unlisted)).toBeNull();
		// a link the code can't be built for is shown as a link
		expect(
			render({
				...stored,
				url: 'https://bsky.app/profile/a.bsky.social/post/3k',
				provider: 'bluesky',
				html: '<script>x()</script>',
			}),
		).toBe('<p><a href="https://bsky.app/profile/a.bsky.social/post/3k">A video</a></p>');
	});
});
