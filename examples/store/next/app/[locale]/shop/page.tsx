import { href, isSort, messages, sorts, type Sort } from '@store/shared';
import { Pagination } from '@/components/Pagination';
import { ProductCard } from '@/components/ProductCard';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { first, localeOf, metadataOf, pageNumber, sameIn, type Params, type Search } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('shop'), messages[locale].shop.title);
}

export default async function Shop({ params, searchParams }: Params & Search) {
	const locale = localeOf((await params).locale);
	const query = await searchParams;
	const t = messages[locale];
	const categories = await api.categories(locale);
	// each value of the query is checked against what the shop has; anything else is the default
	const category = categories.find((c) => c.id === first(query.category))?.id;
	const asked = first(query.sort);
	const sort: Sort = isSort(asked) ? asked : 'title';
	const products = await api.products(locale, { category, sort, page: pageNumber(query.page) });

	/** The shop's address with some of its choices changed. */
	const link = (changes: { category?: string | null; page?: number }) => {
		const params = new URLSearchParams();
		const chosen = changes.category === undefined ? category : changes.category;
		if (chosen) params.set('category', chosen);
		if (sort !== 'title') params.set('sort', sort);
		if (changes.page && changes.page > 1) params.set('page', String(changes.page));
		const text = params.toString();
		return href(locale, 'shop') + (text ? `?${text}` : '');
	};
	const search = link({}).includes('?') ? link({}).slice(link({}).indexOf('?')) : '';

	return (
		<Shell locale={locale} alternates={sameIn('shop', search)} path="shop">
			<div className="page container">
				<h1>{t.shop.title}</h1>
				<div className="filters">
					<nav aria-label={t.shop.categories}>
						<ul>
							<li>
								<a href={link({ category: null })} aria-current={!category ? 'true' : undefined}>
									{t.shop.all}
								</a>
							</li>
							{categories.map((c) => (
								<li key={c.id}>
									<a href={link({ category: c.id })} aria-current={category === c.id ? 'true' : undefined}>
										{c.name}
									</a>
								</li>
							))}
						</ul>
					</nav>
					{/* a plain GET form: it works before the page's script has loaded, and without it */}
					<form method="get" action={href(locale, 'shop')}>
						{category && <input type="hidden" name="category" value={category} />}
						<label htmlFor="sort">{t.shop.sortBy}</label>
						<select id="sort" name="sort" defaultValue={sort}>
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
				{products.docs.length ? (
					<>
						<ul className="grid" data-testid="products">
							{products.docs.map((product) => (
								<ProductCard key={product.id} product={product} locale={locale} />
							))}
						</ul>
						<Pagination locale={locale} page={products.page} total={products.total} limit={products.limit} link={(n) => link({ page: n })} />
					</>
				) : (
					<p>{t.shop.none}</p>
				)}
			</div>
		</Shell>
	);
}
