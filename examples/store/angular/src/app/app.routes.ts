import type { CanMatchFn, Routes } from '@angular/router';
import { defaultLocale, isLocale } from '@store/shared';
import { blogView, cmsPageView, homeView, notFoundView, plainView, postView, productView, searchView, shellView, shopView } from './core/views';
import { BlogPage } from './pages/blog.page';
import { CartPage } from './pages/cart.page';
import { CmsPage } from './pages/cms-page.page';
import { ContactPage } from './pages/contact.page';
import { HomePage } from './pages/home.page';
import { NotFoundPage } from './pages/not-found.page';
import { PostPage } from './pages/post.page';
import { ProductPage } from './pages/product.page';
import { SearchPage } from './pages/search.page';
import { ShopPage } from './pages/shop.page';
import { ThanksPage } from './pages/thanks.page';
import { Shell } from './ui/shell.component';

// `/en/...` and `/es/...` are the sites; any other first part of an address is not a language
const isLanguage: CanMatchFn = (_route, segments) => isLocale(segments[0]?.path);

// the shop and the blog stay when their query changes: they follow it themselves, through their inputs. Search
// reads the CMS again.
const again = 'paramsOrQueryParamsChange' as const;
export const routes: Routes = [
	{
		path: ':locale',
		component: Shell,
		canMatch: [isLanguage],
		resolve: { shell: shellView },
		children: [
			{ path: '', pathMatch: 'full', component: HomePage, resolve: { view: homeView } },
			{ path: 'shop', component: ShopPage, resolve: { view: shopView } },
			{ path: 'shop/:slug', component: ProductPage, resolve: { view: productView } },
			{ path: 'blog', component: BlogPage, resolve: { view: blogView } },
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

