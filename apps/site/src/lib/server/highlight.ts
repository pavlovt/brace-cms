import { createHighlighter } from 'shiki';

// Pages are prerendered, so this runs at build time only: the browser gets coloured HTML and none of
// Shiki. A language used in docs/guide that is missing here stops the build.
const highlighter = await createHighlighter({
	themes: ['github-light-default', 'github-dark-default'],
	langs: ['html', 'js', 'json', 'shellscript', 'shellsession', 'sql', 'ts', 'tsx', 'vue', 'yaml'],
});

/**
 * Code as a `<pre>` block with highlighted tokens. Both themes are in the HTML as CSS variables, and
 * layout.css picks one. Without a language it is plain text.
 */
export function highlight(code: string, lang = 'text', className = ''): string {
	return highlighter.codeToHtml(code, {
		lang,
		themes: { light: 'github-light-default', dark: 'github-dark-default' },
		defaultColor: false,
		transformers: [
			{
				pre(node) {
					node.properties.dir = 'ltr';
					if (className) this.addClassToHast(node, className);
				},
			},
		],
	});
}
