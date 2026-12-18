import { isSort, type Sort } from '@store/shared';

export interface ShopView {
	category?: string;
	sort: Sort;
	page: number;
}

const wholePage = (value: string | undefined) => {
	const n = Number(value);
	return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
};

/** What an address asks of the shop. Each value is checked against what the shop has; anything else is the default. */
export function readShop(get: (name: string) => string | undefined, categories: { id: string }[]): ShopView {
	const sort = get('sort');
	return {
		category: categories.find((c) => c.id === get('category'))?.id,
		sort: isSort(sort) ? sort : 'title',
		page: wholePage(get('page')),
	};
}

/** The page of the blog an address asks for. */
export const readBlog = (get: (name: string) => string | undefined) => wholePage(get('page'));

/** The query of the shop for a view; what is the default is left out. */
export function shopSearch(view: ShopView): string {
	const params = new URLSearchParams();
	if (view.category) params.set('category', view.category);
	if (view.sort !== 'title') params.set('sort', view.sort);
	if (view.page > 1) params.set('page', String(view.page));
	const text = params.toString();
	return text ? `?${text}` : '';
}
