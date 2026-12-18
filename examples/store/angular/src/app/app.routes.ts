import type { CanMatchFn, Routes } from '@angular/router';
import { defaultLocale, isLocale } from '@store/shared';
import { blogView, cmsPageView, homeView, notFoundView, plainView, postView, productView, searchView, shellView, shopView } from './core/views';
import {
	BlogPage,
	CartPage,
	CmsPage,
	ContactPage,
	HomePage,
	NotFoundPage,
	PostPage,
	ProductPage,
	SearchPage,
	ShopPage,
	ThanksPage,
} from './pages/pages';
import { Shell } from './ui/shell';

// `/en/...` and `/es/...` are the sites; any other first part of an address is not a language
const isLanguage: CanMatchFn = (_route, segments) => isLocale(segments[0]?.path);

// a page that is the same for every visitor; the ones with a query read it again when it changes
const again = 'paramsOrQueryParamsChange' as const;

export const routes: Routes = [
	{
		path: ':locale',
		component: Shell,
		canMatch: [isLanguage],
		resolve: { shell: shellView },
		children: [
			{ path: '', pathMatch: 'full', component: HomePage, resolve: { view: homeView } },
			{ path: 'shop', component: ShopPage, runGuardsAndResolvers: again, resolve: { view: shopView } },
			{ path: 'shop/:slug', component: ProductPage, resolve: { view: productView } },
			{ path: 'blog', component: BlogPage, runGuardsAndResolvers: again, resolve: { view: blogView } },
			{ path: 'blog/:slug', component: PostPage, resolve: { view: postView } },
			{ path: 'search', component: SearchPage, runGuardsAndResolvers: again, resolve: { view: searchView } },
			{ path: 'cart', component: CartPage, resolve: { view: plainView('cart', 'cart', (t) => t.cart) } },
			{ path: 'thanks', component: ThanksPage, resolve: { view: plainView('thanks', undefined, (t) => t.thanks) } },
			{ path: 'contact', component: ContactPage, resolve: { view: plainView('contact', 'contact', (t) => t.contact) } },
			{ path: ':slug', component: CmsPage, resolve: { view: cmsPageView } },
			{ path: '**', component: NotFoundPage, resolve: { view: notFoundView } },
		],
	},
	// no language: the site in the default one, saying so
	{
		path: '**',
		component: Shell,
		data: { locale: defaultLocale },
		resolve: { shell: shellView },
		children: [{ path: '**', component: NotFoundPage, resolve: { view: notFoundView } }],
	},
];

