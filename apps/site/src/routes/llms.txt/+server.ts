import llms from '../../../../../docs/llms.txt?raw';

export const prerender = true;
// the file is llms.txt, not llms.txt/index.html
export const trailingSlash = 'never';

/** The reference for AI assistants, as docs/llms.txt at the repository root has it. */
export const GET = () => new Response(llms, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
