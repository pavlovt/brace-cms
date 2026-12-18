import { pickLocale } from '@store/shared';

// the root sends a visitor to the language of their browser
export default defineEventHandler((event) =>
	sendRedirect(event, `/${pickLocale(getRequestHeader(event, 'accept-language'))}`, 302),
);
