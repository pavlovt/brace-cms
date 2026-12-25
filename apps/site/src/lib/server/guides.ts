import { Marked } from 'marked';
import { repo } from '#lib/repo.js';
import { highlight } from './highlight.js';

// the guides are the markdown files in docs/guide at the repository root, read at build time
const files = import.meta.glob('../../../../../docs/guide/*.md', {
	query: '?raw',
	import: 'default',
	eager: true,
}) as Record<string, string>;

/** The guides in reading order. */
const order = [
	'getting-started',
	'integration',
	'content-model',
	'builder',
	'publishing',
	'media',
	'access',
	'security',
	'visitors',
	'webhooks',
	'forms',
	'hooks',
	'automations',
	'flags',
	'ai',
	'shop',
	'api',
	'mcp',
	'types',
	'performance',
	'deployment',
];

export type Guide = { slug: string; title: string; intro: string; source: string };

export const guides: Guide[] = order.map((slug) => {
	const source = files[`../../../../../docs/guide/${slug}.md`];
	if (!source) throw new Error(`docs/guide/${slug}.md is missing`);
	const title = source.match(/^# (.+)$/m)?.[1] ?? slug;
	// the first paragraph after the title
	const intro =
		source
			.split(/\n\s*\n/)
			.find((block) => block.trim() && !block.startsWith('#'))
			?.trim() ?? '';
	return { slug, title, intro, source };
});

/** An anchor id from a heading, as GitHub makes them, so links work in both places. */
export function headingId(text: string): string {
	return text
		.toLowerCase()
		.replace(/<[^>]+>/g, '')
		.replace(/[^\p{L}\p{N}\s-]/gu, '')
		.trim()
		.replace(/\s+/g, '-');
}

/**
 * A guide as HTML, without its title, and its table of contents. A link to another guide,
 * `media.md#resized-images`, becomes a link to that page on the site; other relative links go to
 * the repository.
 */
export function render(guide: Guide) {
	const toc: { id: string; text: string; depth: number }[] = [];
	const marked = new Marked({
		renderer: {
			heading({ tokens, depth, text }) {
				if (depth === 1) return '';
				const id = headingId(text);
				if (depth === 2 || depth === 3) toc.push({ id, text: text.replace(/`/g, ''), depth });
				return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
			},
			code({ text, lang }) {
				return `${highlight(text, lang)}\n`;
			},
			link({ href, tokens }) {
				const inner = this.parser.parseInline(tokens);
				const guideLink = href.match(/^([\w-]+)\.md(#[\w-]+)?$/);
				let url = href;
				// pages are /docs/<slug>/, so another guide is ../<slug>/
				if (guideLink) url = `../${guideLink[1]}/${guideLink[2] ?? ''}`;
				else if (!/^(https?:|#|mailto:)/.test(href)) url = new URL(href, `${repo}/blob/main/docs/guide/`).href;
				return `<a href="${url}">${inner}</a>`;
			},
		},
	});
	return { html: marked.parse(guide.source, { async: false }), toc };
}
