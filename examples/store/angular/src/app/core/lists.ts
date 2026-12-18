import { isSort, type Sort } from '@store/shared';

export interface ShopQuery {
	category?: string;
	sort: Sort;
	page: number;
}

const wholePage = (value: unknown) => {
	const n = Number(Array.isArray(value) ? value[0] : value);
	return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
};
const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

/** What an address asks of the shop. Each value is checked against what the shop has; anything else is the default. */
export function readShop(query: { category?: unknown; sort?: unknown; page?: unknown }, categories: { id: string }[]): ShopQuery {
	const sort = first(query.sort);
	return {
		category: categories.find((c) => c.id === first(query.category))?.id,
		sort: isSort(sort) ? sort : 'title',
		page: wholePage(query.page),
	};
}

/** The page of the blog an address asks for. */
export const readBlog = (query: { page?: unknown }) => wholePage(query.page);

/** The query of the shop for a choice of category, sort and page; what is the default is left out. */
export function shopQuery(category: string | undefined, sort: Sort, page: number): Record<string, string> {
	return {
		...(category ? { category } : {}),
		...(sort !== 'title' ? { sort } : {}),
		...(page > 1 ? { page: String(page) } : {}),
	};
}
