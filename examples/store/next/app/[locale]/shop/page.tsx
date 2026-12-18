import { resource } from '@re-runes/react/reactivity';
import { messages } from '@store/shared';
import { ShopList } from '@/components/ShopList';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { readShop, shopSearch } from '@/lib/lists';
import { first, localeOf, metadataOf, type Params, sameIn, type Search } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('shop'), messages[locale].shop.title);
}

export default async function Shop({ params, searchParams }: Params & Search) {
	const locale = localeOf((await params).locale);
	const query = await searchParams;
	const t = messages[locale];
	const categories = await api.categories(locale);
	const view = readShop((name) => first(query[name]), categories);

	// The resource is made for this request: the first list is fetched here and sent to the browser with the page.
	const first12 = resource(
		() => ({ category: view.category, sort: view.sort, page: view.page }),
		(params) => api.products(locale, params),
	);
	await first12.load();

	return (
		<Shell locale={locale} alternates={sameIn('shop', shopSearch(view))} path="shop">
			<div className="page container">
				<h1>{t.shop.title}</h1>
				<ShopList locale={locale} categories={categories} initial={view} hydrate={first12.dehydrate()} />
			</div>
		</Shell>
	);
}

