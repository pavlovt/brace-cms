import { cleanEmbed, embedFrame, type Embed } from './embed.ts';

/**
 * Rich text is stored as a document tree in the shape Tiptap and ProseMirror use, not as HTML:
 * `{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi', marks: [{ type: 'bold' }] }] }] }`.
 * Only the nodes, marks and attributes below are kept, so a site can render it without
 * trusting what was sent.
 */
export type RichTextMark = { type: string; attrs?: Record<string, unknown> };
export type RichTextNode = {
	type: string;
	attrs?: Record<string, unknown>;
	content?: RichTextNode[];
	text?: string;
	marks?: RichTextMark[];
};

const nodeTypes = new Set([
	'doc',
	'paragraph',
	'heading',
	'bulletList',
	'orderedList',
	'listItem',
	'blockquote',
	'codeBlock',
	'horizontalRule',
	'hardBreak',
	'text',
	'embed',
]);
const markTypes = ['link', 'bold', 'italic', 'underline', 'strike', 'code'] as const;
export const headingLevels = [2, 3, 4];

const maxDepth = 40;
const maxNodes = 50_000;

/** Links may go to web pages, email, phone numbers, or a path or anchor on the same site. */
export const isSafeHref = (href: unknown): href is string =>
	typeof href === 'string' && href.length <= 2000 && /^(https?:\/\/|mailto:|tel:|\/|#|\?)/i.test(href.trim());

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks a rich text document and returns a copy with only the known parts, or the first
 * problem found.
 */
export function cleanRichText(value: unknown): { ok: true; value: RichTextNode } | { ok: false; message: string } {
	let count = 0;
	// a declaration, not an arrow, so TypeScript narrows after a call to it
	function fail(message: string): never {
		throw new Error(message);
	}

	const cleanMarks = (marks: unknown): RichTextMark[] | undefined => {
		if (marks === undefined) return undefined;
		if (!Array.isArray(marks)) fail('Marks must be a list');
		const out: RichTextMark[] = [];
		for (const mark of marks as unknown[]) {
			if (!isObject(mark) || !markTypes.includes(mark.type as (typeof markTypes)[number])) {
				fail(`Unknown text style "${isObject(mark) ? String(mark.type) : mark}"`);
			}
			const m = mark as RichTextMark;
			if (m.type === 'link') {
				const href = m.attrs?.href;
				if (!isSafeHref(href)) fail(`A link must go to http(s), mailto: or tel:, or a path on the site`);
				out.push({ type: 'link', attrs: { href: (href as string).trim() } });
			} else out.push({ type: m.type });
		}
		return out.length ? out : undefined;
	};

	const cleanNode = (node: unknown, depth: number): RichTextNode => {
		if (++count > maxNodes) fail('The text is too long');
		if (depth > maxDepth) fail('The text is nested too deeply');
		if (!isObject(node) || typeof node.type !== 'string') fail('Every part of the text needs a type');
		const { type } = node as RichTextNode;
		if (!nodeTypes.has(type)) fail(`Unknown element "${type}"`);
		if (depth === 0 && type !== 'doc') fail('Rich text must be a document');
		if (depth > 0 && type === 'doc') fail("A document can't contain another one");

		if (type === 'text') {
			const text = (node as RichTextNode).text;
			if (typeof text !== 'string' || text === '') fail('A text node needs text');
			const marks = cleanMarks((node as RichTextNode).marks);
			return marks ? { type, text, marks } : { type, text };
		}

		if (type === 'embed') {
			const embed = cleanEmbed(node.attrs);
			if (!embed) fail('An embed needs a link that was looked up');
			return { type, attrs: embed as Embed };
		}

		const out: RichTextNode = { type };
		const attrs = isObject(node.attrs) ? node.attrs : {};
		if (type === 'heading') {
			const level = Number(attrs.level);
			if (!headingLevels.includes(level)) fail(`Headings must be level ${headingLevels.join(', ')}`);
			out.attrs = { level };
		}
		if (type === 'orderedList' && Number.isInteger(attrs.start) && (attrs.start as number) !== 1) {
			out.attrs = { start: Math.max(0, attrs.start as number) };
		}
		if (type === 'codeBlock' && typeof attrs.language === 'string' && /^[\w+#-]{1,30}$/.test(attrs.language)) {
			out.attrs = { language: attrs.language };
		}
		if (node.content !== undefined) {
			if (!Array.isArray(node.content)) fail('Content must be a list');
			const content = (node.content as unknown[]).map((child) => cleanNode(child, depth + 1));
			if (content.length) out.content = content;
		}
		return out;
	};

	try {
		return { ok: true, value: cleanNode(value, 0) };
	} catch (e) {
		return { ok: false, message: (e as Error).message };
	}
}

/** Whether a document has nothing to show: no text and no rule. */
export function isRichTextEmpty(doc: RichTextNode): boolean {
	if (doc.type === 'text') return !doc.text;
	if (doc.type === 'horizontalRule' || doc.type === 'embed') return false;
	return (doc.content ?? []).every(isRichTextEmpty);
}

const escapeHtml = (text: string) =>
	text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');

const markTags: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code' };

/**
 * HTML for a rich text document. Text is escaped and only known elements are written, so the
 * result is safe to insert into a page even if the document came from somewhere else.
 *
 * An embed is a link to it, unless `embeds` is set: then it is an `<iframe>` of the provider's
 * player, built by `embedFrame` from the stored link (never the provider's own code), or the link
 * when no player can be built for it. A Mastodon post is a frame only when its server is in
 * `mastodon` (the `embeds.mastodon` list of your config).
 */
export function renderRichText(
	doc: unknown,
	{ embeds = false, mastodon = [] }: { embeds?: boolean; mastodon?: string[] } = {},
): string {
	const checked = cleanRichText(doc);
	if (!checked.ok) return '';
	const render = (node: RichTextNode): string => {
		const inner = () => (node.content ?? []).map(render).join('');
		switch (node.type) {
			case 'doc':
				return inner();
			case 'paragraph':
				return `<p>${inner()}</p>`;
			case 'heading':
				return `<h${node.attrs!.level}>${inner()}</h${node.attrs!.level}>`;
			case 'bulletList':
				return `<ul>${inner()}</ul>`;
			case 'orderedList':
				return node.attrs?.start !== undefined
					? `<ol start="${node.attrs.start}">${inner()}</ol>`
					: `<ol>${inner()}</ol>`;
			case 'listItem':
				return `<li>${inner()}</li>`;
			case 'blockquote':
				return `<blockquote>${inner()}</blockquote>`;
			case 'codeBlock': {
				const language = node.attrs?.language ? ` class="language-${escapeHtml(String(node.attrs.language))}"` : '';
				return `<pre><code${language}>${inner()}</code></pre>`;
			}
			case 'horizontalRule':
				return '<hr>';
			case 'hardBreak':
				return '<br>';
			case 'embed': {
				const embed = node.attrs as Embed;
				const frame = embeds ? embedFrame(embed, { mastodon }) : null;
				return frame
					? `<div class="embed embed-${embed.provider}">${frame}</div>`
					: `<p><a href="${escapeHtml(embed.url)}">${escapeHtml(embed.title || embed.url)}</a></p>`;
			}
			case 'text': {
				let html = escapeHtml(node.text ?? '');
				// the link outermost, then the styles in a fixed order
				for (const mark of [...(node.marks ?? [])].sort(
					(a, b) => markTypes.indexOf(b.type as never) - markTypes.indexOf(a.type as never),
				)) {
					html =
						mark.type === 'link'
							? `<a href="${escapeHtml(String(mark.attrs!.href))}">${html}</a>`
							: `<${markTags[mark.type]}>${html}</${markTags[mark.type]}>`;
				}
				return html;
			}
			default:
				return '';
		}
	};
	return render(checked.value);
}

/** The words of a document, with blocks on their own lines: for search, excerpts and lists. */
export function richTextToText(doc: unknown): string {
	const checked = cleanRichText(doc);
	if (!checked.ok) return '';
	const blocks = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote']);
	const walk = (node: RichTextNode): string => {
		if (node.type === 'text') return node.text ?? '';
		if (node.type === 'hardBreak') return '\n';
		if (node.type === 'embed') return `${String(node.attrs!.title)}\n`;
		const text = (node.content ?? []).map(walk).join('');
		return blocks.has(node.type) ? `${text}\n` : text;
	};
	return walk(checked.value)
		.replace(/\n{2,}/g, '\n')
		.trim();
}
