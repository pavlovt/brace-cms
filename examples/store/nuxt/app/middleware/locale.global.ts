import { isLocale } from '@store/shared';

// `/en/...` and `/es/...` are the sites; any other first part of an address is not a language
export default defineNuxtRouteMiddleware((to) => {
	const first = to.path.split('/')[1];
	if (first && !isLocale(first)) throw createError({ statusCode: 404, fatal: true });
});
