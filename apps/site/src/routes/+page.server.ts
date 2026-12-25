import { highlight } from '#lib/server/highlight.js';
import type { PageServerLoad } from './$types';

const install = '$ npm install @brace-cms/cms';
const run = '$ npx brace-cms\nbrace-cms on http://localhost:4000';
const config = `// cms.config.ts
import { defineConfig } from '@brace-cms/cms';

export default defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'slug' },
				{ name: 'body', type: 'richText' },
			],
		},
	],
});`;

/**
 * The blocks are whole <pre> elements as HTML. BraceML puts the children of <pre> on indented lines
 * of their own, and that whitespace would show (BUGS.md).
 */
const code = (text: string, lang: string) =>
	highlight(text, lang, 'overflow-x-auto rounded-lg border bg-muted p-4 text-sm');

export const load: PageServerLoad = () => ({
	install: code(install, 'shellsession'),
	config: code(config, 'ts'),
	run: code(run, 'shellsession'),
});
