// The docs as plain text for models (https://llmstxt.org): an index, every page in one file, and each page as
// Markdown. Pure functions on the page list, so a test can run them without the Vite-only imports of guides.ts.

export const site = 'https://pavlovt.github.io/brace-cms';

const sources = 'https://github.com/pavlovt/brace-cms/blob/main/docs/guide/';

/** A docs page: the list of guides at /docs/ has the slug '', and each guide its own. */
export type Page = { slug: string; title: string; intro: string; source: string };

/** `slug` of a page in a URL: the list of guides is `index`. */
export const slugOf = (page: Pick<Page, 'slug'>) => page.slug || 'index';

export const markdownUrl = (page: Pick<Page, 'slug'>) => `${site}/docs/${slugOf(page)}.md`;

/** The first sentence of a page's first paragraph, without links and bold. */
export function describe(intro: string): string {
	const text = intro
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\*\*/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	return text.split(/(?<=[.!?]) (?=[A-Z`])/)[0] ?? text;
}

/** A guide's Markdown with absolute links, so they work in the copy and in llms-full.txt. Code is left alone. */
export function markdown(source: string): string {
	const absolute = (href: string) => {
		const guide = href.match(/^([\w-]+)\.md(#[\w-]+)?$/);
		if (guide) return `${site}/docs/${guide[1]}.md${guide[2] ?? ''}`;
		return /^(https?:|#|mailto:)/.test(href) ? href : new URL(href, sources).href;
	};
	return source
		.replace(/\r\n/g, '\n')
		.split(/(```[\s\S]*?```|`[^`\n]*`)/)
		.map((part, i) => (i % 2 ? part : part.replace(/\]\(([^)\s]+)\)/g, (_, href) => `](${absolute(href)})`)))
		.join('');
}

/** The page at /docs/: the list of guides, as Markdown. */
export function indexPage(title: string, intro: string, guides: Page[]): Page {
	const links = guides.map((g) => `- [${g.title}](${g.slug}.md): ${describe(g.intro)}`);
	return { slug: '', title, intro, source: `# ${title}\n\n${intro}\n\n${links.join('\n')}\n` };
}

/** `/llms-full.txt`: every page, one after the other, each with its title and the URL of its Markdown. */
export function llmsFull(pages: Page[]): string {
	const parts = pages.map((p) => {
		const body = markdown(p.source)
			.replace(/^# .+\n/, '')
			.trim();
		return `# ${p.title}\n\n${markdownUrl(p)}\n\n${body}`;
	});
	return `${parts.join('\n\n---\n\n')}\n`;
}

/** `/llms.txt`: the reference sheet, the size of llms-full.txt under its summary, and a line for each page. */
export function llmsTxt(reference: string, pages: Page[]): string {
	const size = Math.round(new TextEncoder().encode(llmsFull(pages)).length / 1024);
	const full = `Everything in one file: ${site}/llms-full.txt (${size} KB)`;
	const sheet = reference.replace(/\r\n/g, '\n').replace(/^(> .*\n)+/m, (summary) => `${summary}\n${full}\n`);
	const lines = pages.map((p) => `- [${p.title}](${markdownUrl(p)}): ${describe(p.intro)}`);
	return `${sheet.trimEnd()}\n\n## Guides\n\n${lines.join('\n')}\n`;
}
