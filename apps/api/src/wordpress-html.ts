// HTML as WordPress stores it, turned into a rich text document. Only what rich text has is kept;
// the rest is reported. Written by hand, since this is all the HTML brace-cms ever reads.
import { isSafeHref, type RichTextMark, type RichTextNode } from '@brace-cms/schema';

const named: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	hellip: '…',
	mdash: '—',
	ndash: '–',
	lsquo: '‘',
	rsquo: '’',
	sbquo: '‚',
	ldquo: '“',
	rdquo: '”',
	bdquo: '„',
	laquo: '«',
	raquo: '»',
	copy: '©',
	reg: '®',
	trade: '™',
	euro: '€',
	pound: '£',
	deg: '°',
	times: '×',
	middot: '·',
	bull: '•',
};

export const decodeEntities = (text: string) =>
	text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
		if (name[0] !== '#') return Object.hasOwn(named, name) ? named[name] : whole;
		const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

type Element = { tag: string; attrs: Record<string, string>; children: (Element | string)[] };

const voids = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'col', 'area', 'embed', 'param']);
/** Elements whose content isn't HTML. */
const raw = new Set(['script', 'style']);
const closesParagraph = new Set([
	'p',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'ul',
	'ol',
	'blockquote',
	'pre',
	'hr',
	'table',
	'figure',
	'div',
]);

function parse(html: string): Element {
	const root: Element = { tag: '', attrs: {}, children: [] };
	const stack = [root];
	const token =
		/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/([a-z][\w-]*)\s*>|<([a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<|[^<]+/gi;
	let match: RegExpExecArray | null;
	while ((match = token.exec(html))) {
		const [whole, closing, opening, rest] = match;
		const top = () => stack[stack.length - 1];
		if (whole.startsWith('<!')) continue;
		if (closing) {
			const at = stack.findLastIndex((e) => e.tag === closing.toLowerCase());
			if (at > 0) stack.length = at;
			continue;
		}
		if (!opening) {
			top().children.push(decodeEntities(whole));
			continue;
		}
		const tag = opening.toLowerCase();
		const attrs: Record<string, string> = {};
		for (const [, name, double, single, bare] of rest.matchAll(
			/([^\s"'=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
		)) {
			attrs[name.toLowerCase()] = decodeEntities(double ?? single ?? bare ?? '');
		}
		if (closesParagraph.has(tag) && top().tag === 'p') stack.pop();
		if (tag === 'li' && top().tag === 'li') stack.pop();
		const element: Element = { tag, attrs, children: [] };
		top().children.push(element);
		if (raw.has(tag)) {
			const end = html.toLowerCase().indexOf(`</${tag}`, token.lastIndex);
			token.lastIndex = end < 0 ? html.length : end;
		} else if (!voids.has(tag) && !rest.endsWith('/')) stack.push(element);
	}
	return root;
}

/** The link that an embedded player stands for. */
function embedLink(src: string): string {
	const url = src.startsWith('//') ? `https:${src}` : src;
	const youtube = url.match(/^https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/);
	if (youtube) return `https://www.youtube.com/watch?v=${youtube[1]}`;
	const vimeo = url.match(/^https?:\/\/player\.vimeo\.com\/video\/(\d+)/);
	return vimeo ? `https://vimeo.com/${vimeo[1]}` : url;
}

export type Converted = {
	doc: RichTextNode;
	/** The images of the text, which rich text has no place for. */
	images: { src: string; alt: string }[];
	/** What was left out or changed. */
	problems: string[];
};

const markTags: Record<string, string> = {
	strong: 'bold',
	b: 'bold',
	em: 'italic',
	i: 'italic',
	u: 'underline',
	s: 'strike',
	strike: 'strike',
	del: 'strike',
	code: 'code',
};

/**
 * `isEmbed` says which links can be embeds; one on a line of its own, or in an iframe, becomes an
 * embed node with only its url, for the caller to look up.
 */
export function htmlToRichText(html: string, isEmbed: (link: string) => boolean): Converted {
	const images: Converted['images'] = [];
	const problems = new Set<string>();
	// the classic editor stores paragraphs as blank lines, without tags
	const classic = !/<p[\s>]/i.test(html) && !html.includes('<!-- wp:');
	for (const [, name] of html.matchAll(/(?<!\[)\[([a-z][\w-]*)(?=[\s\]/])[^\]]*\]/g))
		problems.add(`the shortcode [${name}] stays as text`);

	const textOf = (node: Element | string): string =>
		typeof node === 'string' ? node : node.tag === 'br' ? '\n' : node.children.map(textOf).join('');

	/** The blocks of a list of nodes, with loose text and inline elements gathered into paragraphs. */
	const blocks = (nodes: (Element | string)[]): RichTextNode[] => {
		const out: RichTextNode[] = [];
		let line: RichTextNode[] = [];
		const flush = () => {
			while (line.length && (line[0].type === 'hardBreak' || !line[0].text?.trim())) line.shift();
			while (line.length && (line.at(-1)!.type === 'hardBreak' || !line.at(-1)!.text?.trim())) line.pop();
			if (line.length) {
				line[0] = { ...line[0], text: line[0].text!.trimStart() };
				line[line.length - 1] = { ...line.at(-1)!, text: line.at(-1)!.text!.trimEnd() };
				const link = line.length === 1 ? line[0].text! : '';
				out.push(
					link && /^https:\/\/\S+$/.test(link) && isEmbed(link)
						? { type: 'embed', attrs: { url: link } }
						: { type: 'paragraph', content: line },
				);
			}
			line = [];
		};
		const inline = (node: Element | string, marks: RichTextMark[]) => {
			if (typeof node === 'string') {
				const parts = classic ? node.replace(/\r/g, '').split(/(\n\s*\n|\n)/) : [node];
				for (const part of parts) {
					if (classic && /^\n\s*\n$/.test(part)) flush();
					else if (classic && part === '\n') {
						if (line.length) line.push({ type: 'hardBreak' });
					} else {
						const text = part.replace(/[ \t\r\n]+/g, ' ');
						if (text) line.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
					}
				}
				return;
			}
			const { tag, attrs, children } = node;
			if (tag === 'br') line.push({ type: 'hardBreak' });
			else if (tag === 'img') {
				if (attrs.src) images.push({ src: attrs.src, alt: attrs.alt ?? '' });
				problems.add('images in the text are left out; they are in the media library');
			} else if (raw.has(tag)) problems.add(`<${tag}> is left out`);
			else if (tag === 'iframe') {
				flush();
				const link = embedLink(attrs.src ?? '');
				if (isEmbed(link)) out.push({ type: 'embed', attrs: { url: link } });
				else if (isSafeHref(link)) {
					problems.add('a frame became a link');
					out.push({
						type: 'paragraph',
						content: [{ type: 'text', text: link, marks: [{ type: 'link', attrs: { href: link } }] }],
					});
				}
			} else if (/^(p|h[1-6]|ul|ol|blockquote|pre|hr|div|figure|figcaption|table|thead|tbody|tr)$/.test(tag)) {
				flush();
				out.push(...block(node));
			} else {
				let next = marks;
				const mark = Object.hasOwn(markTags, tag) ? markTags[tag] : undefined;
				if (mark && !marks.some((m) => m.type === mark)) next = [...marks, { type: mark }];
				if (tag === 'a' && attrs.href) {
					if (isSafeHref(attrs.href))
						next = [...marks.filter((m) => m.type !== 'link'), { type: 'link', attrs: { href: attrs.href.trim() } }];
					else problems.add('a link with an unsafe address is plain text');
				}
				for (const child of children) inline(child, next);
			}
		};
		for (const node of nodes) inline(node, []);
		flush();
		return out;
	};

	const block = (node: Element): RichTextNode[] => {
		const { tag, attrs, children } = node;
		if (tag === 'hr') return [{ type: 'horizontalRule' }];
		if (/^h[1-6]$/.test(tag)) {
			const content = blocks(children).flatMap((b) => b.content ?? []);
			return content.length
				? [{ type: 'heading', attrs: { level: Math.min(Math.max(Number(tag[1]), 2), 4) }, content }]
				: [];
		}
		if (tag === 'pre') {
			const text = textOf(node)
				.replace(/\r/g, '')
				.replace(/^\n|\n$/g, '');
			const code = children.find((c): c is Element => typeof c !== 'string' && c.tag === 'code');
			const language = `${attrs.class ?? ''} ${code?.attrs.class ?? ''}`.match(/language-([\w+#-]{1,30})/)?.[1];
			return text
				? [{ type: 'codeBlock', ...(language ? { attrs: { language } } : {}), content: [{ type: 'text', text }] }]
				: [];
		}
		if (tag === 'ul' || tag === 'ol') {
			const items = children
				.filter((c): c is Element => typeof c !== 'string' && c.tag === 'li')
				.map((li) => ({ type: 'listItem', content: blocks(li.children) }))
				.filter((item) => item.content.length);
			const start = Number(attrs.start);
			return items.length
				? [
						{
							type: tag === 'ul' ? 'bulletList' : 'orderedList',
							...(tag === 'ol' && Number.isInteger(start) ? { attrs: { start } } : {}),
							content: items,
						},
					]
				: [];
		}
		if (tag === 'blockquote') {
			const content = blocks(children);
			return content.length ? [{ type: 'blockquote', content }] : [];
		}
		if (tag === 'table') problems.add('tables become paragraphs');
		// everything else only groups what is inside; a table cell's text gets a space after it
		return blocks(tag === 'tr' ? children.flatMap((c) => [c, ' ']) : children);
	};

	const content = blocks(parse(html).children);
	return { doc: { type: 'doc', content }, images, problems: [...problems] };
}
