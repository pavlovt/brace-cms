'use client';
import { $effect, $state, useFactory } from '@re-runes/react';
import { type ResourceDehydrated, resource } from '@re-runes/react/reactivity';
import { type Category, createApi, href, type List, type Locale, messages, type Product, type Sort, sorts } from '@store/shared';
import { publicCms } from '@/lib/cms';
import { readShop, type ShopView, shopSearch } from '@/lib/lists';
import { Pagination } from './Pagination';
import { ProductCard } from './ProductCard';

/**
 * The shop's list. The page's address says what to show; here the address is followed without loading the page again,
 * and the list of each filter, sort and page that was seen is kept, so going back shows it at once. The server sends
 * the first list with the page, and the browser starts from it without asking again.
 */
export function ShopList({
	locale,
	categories,
	initial,
	hydrate,
}: {
	locale: Locale;
	categories: Category[];
	initial: ShopView;
	hydrate?: ResourceDehydrated<List<Product>>;
}) {
	const t = messages[locale];
	const view = $state({ ...initial });
	const products = useFactory(() =>
		resource(
			() => ({ category: view.category, sort: view.sort, page: view.page }),
			(params) => createApi(publicCms).products(locale, params),
			{ hydrate, keepPrevious: true, staleTime: 60_000, name: 'products' },
		),
	);

	const show = (next: ShopView) => {
		view.category = next.category;
		view.sort = next.sort;
		view.page = next.page;
	};
	// Back and Forward
	$effect(() => {
		const onPop = () => {
			const params = new URLSearchParams(location.search);
			show(readShop((name) => params.get(name) ?? undefined, categories));
		};
		addEventListener('popstate', onPop);
		return () => removeEventListener('popstate', onPop);
	});

	/** The shop's address with some of its choices changed. */
	const next = (changes: { category?: string | null; page?: number }): ShopView => ({
		category: changes.category === undefined ? view.category : (changes.category ?? undefined),
		sort: view.sort,
		page: changes.page ?? 1,
	});
	const link = (changes: { category?: string | null; page?: number }) => href(locale, 'shop') + shopSearch(next(changes));
	const go = (changes: { category?: string | null; page?: number }) => (e: React.MouseEvent) => {
		e.preventDefault();
		const target = next(changes);
		history.pushState(null, '', href(locale, 'shop') + shopSearch(target));
		show(target);
	};

	const list = products.current;
	return (
		<>
			<div className="filters">
				<nav aria-label={t.shop.categories}>
					<ul>
						<li>
							<a href={link({ category: null })} onClick={go({ category: null })} aria-current={!view.category ? 'true' : undefined}>
								{t.shop.all}
							</a>
						</li>
						{categories.map((c) => (
							<li key={c.id}>
								<a href={link({ category: c.id })} onClick={go({ category: c.id })} aria-current={view.category === c.id ? 'true' : undefined}>
									{c.name}
								</a>
							</li>
						))}
					</ul>
				</nav>
				{/* a plain GET form: it works before the page's script has loaded, and without it */}
				<form method="get" action={href(locale, 'shop')}>
					{view.category && <input type="hidden" name="category" value={view.category} />}
					<label htmlFor="sort">{t.shop.sortBy}</label>
					<select id="sort" name="sort" defaultValue={view.sort}>
						{(Object.keys(sorts) as Sort[]).map((key) => (
							<option key={key} value={key}>
								{t.shop.sort[key]}
							</option>
						))}
					</select>
					<button className="btn btn--small" type="submit">
						{t.shop.sortBy}
					</button>
				</form>
			</div>
			{list?.docs.length ? (
				<>
					<ul className="grid" data-testid="products">
						{list.docs.map((product) => (
							<ProductCard key={product.id} product={product} locale={locale} />
						))}
					</ul>
					<Pagination
						locale={locale}
						page={list.page}
						total={list.total}
						limit={list.limit}
						link={(n) => link({ page: n })}
						go={(n) => {
							const target = next({ page: n });
							history.pushState(null, '', href(locale, 'shop') + shopSearch(target));
							show(target);
						}}
					/>
				</>
			) : list ? (
				<p>{t.shop.none}</p>
			) : null}
		</>
	);
}
