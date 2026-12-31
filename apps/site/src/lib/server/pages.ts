import { indexPage } from '#lib/llms.js';
import { m } from '#lib/paraglide/messages.js';
import { guides } from './guides.js';

/** Every docs page in reading order, for llms.txt, llms-full.txt and the Markdown copies. */
export const pages = [
	indexPage(m.nav_docs({}, { locale: 'en' }), m.docs_intro({}, { locale: 'en' }), guides),
	...guides,
];
