import type { RichText } from './types.js';

const escapeHtml = (text: string) =>
	text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Only these schemes in a link; anything else (`javascript:`) is left as plain text. */
const safeHref = (href: unknown) => (typeof href === 'string' && /^(https?:|mailto:|\/|#)/i.test(href) ? href : null);

function mark(html: string, type: string, attrs?: Record<string, unknown>) {
	switch (type) {
		case 'bold':
			return `<strong>${html}</strong>`;
		case 'italic':
			return `<em>${html}</em>`;
		case 'code':
			return `<code>${html}</code>`;
		case 'link': {
			const href = safeHref(attrs?.href);
			return href ? `<a href="${escapeHtml(href)}">${html}</a>` : html;
		}
		default:
			return html;
	}
}

/**
 * A rich text value of the CMS as HTML. Every piece of text is escaped, and only a few kinds of node and mark are
 * known, so what an editor types can't put a script in the page. Frameworks put it in with their own "raw HTML" feature.
 */
export function richTextHtml(node: RichText | null | undefined): string {
	if (!node) return '';
	const inner = () => (node.content ?? []).map(richTextHtml).join('');
	switch (node.type) {
		case 'doc':
			return inner();
		case 'text':
			return (node.marks ?? []).reduce((html, m) => mark(html, m.type, m.attrs), escapeHtml(node.text ?? ''));
		case 'paragraph':
			return `<p>${inner()}</p>`;
		case 'heading': {
			const level = Math.min(Math.max(Number(node.attrs?.level) || 2, 2), 4);
			return `<h${level}>${inner()}</h${level}>`;
		}
		case 'bulletList':
			return `<ul>${inner()}</ul>`;
		case 'orderedList':
			return `<ol>${inner()}</ol>`;
		case 'listItem':
			return `<li>${inner()}</li>`;
		case 'blockquote':
			return `<blockquote>${inner()}</blockquote>`;
		case 'hardBreak':
			return '<br>';
		default:
			return inner();
	}
}
