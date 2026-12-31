import { error } from '@sveltejs/kit';
import { markdown, slugOf } from '#lib/llms.js';
import { pages } from '#lib/server/pages.js';
import type { EntryGenerator, RequestHandler } from './$types';

export const prerender = true;
// the file is media.md, not media.md/index.html
export const trailingSlash = 'never';

export const entries: EntryGenerator = () => pages.map((p) => ({ page: slugOf(p) }));

/** Every docs page as Markdown, at /docs/<page>.md (the list of guides is index.md). */
export const GET: RequestHandler = ({ params }) => {
	const page = pages.find((p) => slugOf(p) === params.page);
	if (!page) error(404, 'Page not found');
	return new Response(markdown(page.source), { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
};
