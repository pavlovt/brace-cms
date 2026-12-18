import { error } from '@sveltejs/kit';

// an address with several parts that no page has: a translated "not found" with the site around it
export const load = () => {
	error(404);
};
