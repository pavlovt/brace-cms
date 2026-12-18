import { defaultLocale, isLocale } from '@store/shared';
import type { Handle } from '@sveltejs/kit/hooks';

// puts the language of the page in <html lang>
export const handle: Handle = ({ event, resolve }) => {
	const first = event.url.pathname.split('/')[1];
	const lang = isLocale(first) ? first : defaultLocale;
	return resolve(event, { transformPageChunk: ({ html }) => html.replace('%lang%', lang) });
};
