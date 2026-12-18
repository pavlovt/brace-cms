import { isSort, type Locale, type Sort } from '@store/shared';
import { cmsApi } from '#lib/server/cms.js';

export const load = async ({ params, url, fetch }) => {
	const api = cmsApi(fetch);
	const locale = params.locale as Locale;
	const categories = await api.categories(locale);
	// each value of the query is checked against what the shop has; anything else is the default
	const asked = url.searchParams.get('category');
	const category = categories.find((c) => c.id === asked)?.id;
	const sortAsked = url.searchParams.get('sort');
	const sort: Sort = isSort(sortAsked) ? sortAsked : 'title';
	const n = Number(url.searchParams.get('page'));
	const page = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
	const products = await api.products(locale, { category, sort, page });
	return { categories, category, sort, products };
};
