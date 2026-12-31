import { llmsTxt } from '#lib/llms.js';
import { pages } from '#lib/server/pages.js';
import llms from '../../../../../docs/llms.txt?raw';

export const prerender = true;
// the file is llms.txt, not llms.txt/index.html
export const trailingSlash = 'never';

/** The reference for AI assistants, as docs/llms.txt at the repository root has it, then an index of the docs. */
export const GET = () =>
	new Response(llmsTxt(llms, pages), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
