import { pickLocale } from '@store/shared';
import { redirect } from '@sveltejs/kit';

// the root sends a visitor to the language of their browser
export const load = ({ request }) => {
	redirect(302, `/${pickLocale(request.headers.get('accept-language'))}`);
};
