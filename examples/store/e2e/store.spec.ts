import { expect, test as base, type Page } from '@playwright/test';
import { messages, type Locale } from '@store/shared';

/**
 * A page of a site is ready for a click when it sets `data-ready="true"` on `<html>` (after the framework took over the
 * page); before that a form would still be sent the plain way. `goto` and `reload` wait for it on pages that are HTML.
 */
const test = base.extend({
	page: async ({ page }, use) => {
		const wait = async (res: Awaited<ReturnType<Page['goto']>>) => {
			if (res?.ok() && (res.headers()['content-type'] ?? '').includes('text/html'))
				await page.locator('html[data-ready="true"]').waitFor();
			return res;
		};
		const { goto, reload } = page;
		page.goto = async (url, options) => wait(await goto.call(page, url, options));
		page.reload = async (options) => wait(await reload.call(page, options));
		await use(page);
	},
});

const cms = process.env.CMS_URL ?? 'http://localhost:4000';
const languages: Locale[] = ['en', 'es'];

const cards = (page: Page, kind: 'products' | 'posts') => page.getByTestId(kind).locator('.card');
/** A message that is shown (a framework may keep an empty `role="alert"` of its own, for announcing page changes). */
const alert = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/ });
const cartCount = (page: Page) => page.getByTestId('cart-count');
/** The cart is kept in the browser; every test starts with an empty one. */
test.beforeEach(async ({ page }) => {
	await page.addInitScript(() => {
		if (!sessionStorage.getItem('seen')) {
			localStorage.clear();
			sessionStorage.setItem('seen', '1');
		}
	});
});

test.describe('language', () => {
	test('the root sends a visitor to the language of their browser', async ({ browser }) => {
		for (const [browserLocale, expected] of [
			['es-ES', 'es'],
			['en-GB', 'en'],
			['fr-FR', 'en'],
		] as const) {
			const context = await browser.newContext({ locale: browserLocale });
			const page = await context.newPage();
			await page.goto('/');
			await expect(page).toHaveURL(new RegExp(`/${expected}/?$`));
			await expect(page.locator('html')).toHaveAttribute('lang', expected);
			await context.close();
		}
	});

	test('the switcher goes to the same page in the other language, with its own address', async ({ page }) => {
		const pairs = [
			['/en/shop/ethiopia-yirgacheffe', '/es/shop/etiopia-yirgacheffe'],
			['/en/blog/better-pour-over-at-home', '/es/blog/mejor-cafe-de-filtro-en-casa'],
			['/en/about-us', '/es/sobre-nosotros'],
			['/en/shop', '/es/shop'],
		];
		for (const [en, es] of pairs) {
			await page.goto(en);
			await page.locator('.lang a[hreflang="es"]').click();
			await expect(page).toHaveURL(new RegExp(`${es}$`));
			await expect(page.locator('html')).toHaveAttribute('lang', 'es');
			await page.locator('.lang a[hreflang="en"]').click();
			await expect(page).toHaveURL(new RegExp(`${en}$`));
		}
	});

	test('a page says which language it is in and where its translation is', async ({ page }) => {
		await page.goto('/es/shop/etiopia-yirgacheffe');
		await expect(page.locator('html')).toHaveAttribute('lang', 'es');
		await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/es\/shop\/etiopia-yirgacheffe$/);
		await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
			'href',
			/\/en\/shop\/ethiopia-yirgacheffe$/,
		);
		await expect(page.locator('link[rel="alternate"][hreflang="es"]')).toHaveAttribute(
			'href',
			/\/es\/shop\/etiopia-yirgacheffe$/,
		);
		await expect(page).toHaveTitle(/Etiopía Yirgacheffe/);
		await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Jazmín/);
	});
});

for (const locale of languages) {
	const t = messages[locale];

	test.describe(`home, in ${locale}`, () => {
		test('shows the featured coffee, the latest posts and the menus', async ({ page }) => {
			await page.goto(`/${locale}`);
			await expect(page.getByRole('heading', { level: 1 })).toHaveText(
				locale === 'en' ? 'Small-batch coffee, roasted every week.' : 'Café de lotes pequeños, tostado cada semana.',
			);
			await expect(page.getByRole('heading', { name: t.home.featured })).toBeVisible();
			await expect(cards(page, 'products')).toHaveCount(5);
			await expect(cards(page, 'posts')).toHaveCount(3);
			const header = page.locator('header');
			await expect(header.getByRole('link', { name: t.nav.shop })).toHaveAttribute('href', `/${locale}/shop`);
			await expect(header.getByRole('link', { name: t.nav.blog })).toHaveAttribute('href', `/${locale}/blog`);
			await expect(header.getByRole('link', { name: t.nav.contact })).toHaveAttribute('href', `/${locale}/contact`);
			// the menus of pages come from the CMS, in this language
			await expect(header.getByRole('link', { name: locale === 'en' ? 'About us' : 'Sobre nosotros' })).toBeVisible();
			await expect(
				page.locator('footer').getByRole('link', { name: locale === 'en' ? 'Terms & conditions' : 'Términos y condiciones' }),
			).toBeVisible();
		});
	});

	test.describe(`shop, in ${locale}`, () => {
		test('lists the products in pages of twelve', async ({ page }) => {
			await page.goto(`/${locale}/shop`);
			await expect(page.getByRole('heading', { level: 1, name: t.shop.title })).toBeVisible();
			await expect(cards(page, 'products')).toHaveCount(12);
			await page.getByRole('link', { name: t.pagination.next }).click();
			await expect(page).toHaveURL(/page=2/);
			await expect(cards(page, 'products')).toHaveCount(1);
		});

		test('filters by category and sorts by price', async ({ page }) => {
			await page.goto(`/${locale}/shop`);
			await page.locator('.filters').getByRole('link', { name: locale === 'en' ? 'Gifts' : 'Regalos' }).click();
			await expect(page).toHaveURL(/category=gifts/);
			await expect(cards(page, 'products')).toHaveCount(2);

			await page.goto(`/${locale}/shop?sort=price`);
			await expect(cards(page, 'products').first()).toContainText(locale === 'en' ? 'Paper filters' : 'Filtros de papel');
			await page.goto(`/${locale}/shop?sort=-price`);
			await expect(cards(page, 'products').first()).toContainText(locale === 'en' ? 'starter kit' : 'Kit de inicio');
			// a sort the shop doesn't have is the default one, not an error
			const res = await page.goto(`/${locale}/shop?sort=constructor&category=__proto__`);
			expect(res?.status()).toBe(200);
		});

		test('shows a product with its sizes, price and sold-out sizes', async ({ page }) => {
			await page.goto(`/${locale}/shop/${locale === 'en' ? 'kenya-aa' : 'kenia-aa'}`);
			await expect(page.getByRole('heading', { level: 1 })).toHaveText(locale === 'en' ? 'Kenya AA' : 'Kenia AA');
			const sizes = page.locator('select[name="variant"] option');
			await expect(sizes).toHaveCount(2);
			await expect(sizes.nth(0)).toBeEnabled();
			await expect(sizes.nth(1)).toBeDisabled();
			await expect(page.getByTestId('price')).toContainText(locale === 'en' ? '€13.90' : '13,90');
		});

		test('says a product that does not exist is not found', async ({ page }) => {
			const res = await page.goto(`/${locale}/shop/nothing-here`);
			expect(res?.status()).toBe(404);
			await expect(page.getByRole('heading', { name: t.notFound.title })).toBeVisible();
		});
	});

	test.describe(`cart, in ${locale}`, () => {
		const slug = locale === 'en' ? 'ethiopia-yirgacheffe' : 'etiopia-yirgacheffe';

		test('keeps what is added, changes quantities and empties', async ({ page }) => {
			await page.goto(`/${locale}/cart`);
			await expect(page.getByText(t.cart.empty)).toBeVisible();

			await page.goto(`/${locale}/shop/${slug}`);
			await page.locator('select[name="variant"]').selectOption('1 kg');
			await page.getByRole('button', { name: t.shop.add }).click();
			await expect(page.getByRole('status')).toHaveText(t.shop.added);
			await expect(cartCount(page)).toHaveText('1');

			await page.goto(`/${locale}/cart`);
			const rows = page.locator('table.cart tbody tr');
			await expect(rows).toHaveCount(1);
			await expect(rows.first()).toContainText('1 kg');
			await expect(page.getByTestId('cart-total')).toContainText(locale === 'en' ? '€42.00' : '42,00');
			await page.getByLabel(t.cart.quantity).fill('2');
			await expect(page.getByTestId('cart-total')).toContainText(locale === 'en' ? '€84.00' : '84,00');
			await expect(cartCount(page)).toHaveText('2');

			// it is still there after a reload, and in the other language
			await page.reload();
			await expect(cartCount(page)).toHaveText('2');
			await page.goto(`/${locale === 'en' ? 'es' : 'en'}/cart`);
			await expect(cartCount(page)).toHaveText('2');

			await page.goto(`/${locale}/cart`);
			await page.getByRole('button', { name: t.cart.remove }).click();
			await expect(page.getByText(t.cart.empty)).toBeVisible();
			await expect(cartCount(page)).toHaveCount(0);
		});

		test('opens the payment page in the language of the cart, and clears the cart on the way back', async ({ page }) => {
			await page.goto(`/${locale}/shop/${slug}`);
			await page.getByRole('button', { name: t.shop.add }).click();
			await expect(cartCount(page)).toHaveText('1');
			await page.goto(`/${locale}/cart`);

			let sent: { items: unknown; locale: string; email?: string } | undefined;
			await page.route('**/api/shop/checkout', async (route) => {
				sent = route.request().postDataJSON();
				await route.fulfill({
					status: 201,
					headers: { 'access-control-allow-origin': '*' },
					json: { id: 'c1', url: new URL(`/${locale}/thanks?session_id=cs_test_1`, page.url()).href },
				});
			});
			await page.getByLabel(t.cart.email).fill('buyer@example.com');
			await page.getByRole('button', { name: t.cart.checkout }).click();
			await expect(page).toHaveURL(new RegExp(`/${locale}/thanks`));
			expect(sent).toEqual({
				items: [{ product: 'ethiopia', variant: '250 g', quantity: 1 }],
				locale,
				email: 'buyer@example.com',
			});
			await expect(page.getByRole('heading', { level: 1, name: t.thanks.title })).toBeVisible();
			await expect(cartCount(page)).toHaveCount(0);
		});

		test('says why a checkout was refused', async ({ page }) => {
			await page.goto(`/${locale}/shop/${slug}`);
			await page.getByRole('button', { name: t.shop.add }).click();
			await page.goto(`/${locale}/cart`);
			const refuse = (status: number, body: unknown) =>
				page.route('**/api/shop/checkout', (route) =>
					route.fulfill({ status, headers: { 'access-control-allow-origin': '*' }, json: body }),
				);
			await refuse(409, { error: 'out_of_stock', item: 0 });
			await page.getByRole('button', { name: t.cart.checkout }).click();
			await expect(alert(page)).toHaveText(t.cart.errors.out_of_stock);
			await page.unroute('**/api/shop/checkout');
			await refuse(404, { error: 'not_found' });
			await page.getByRole('button', { name: t.cart.checkout }).click();
			await expect(alert(page)).toHaveText(t.cart.errors.unavailable);
		});
	});

	test.describe(`blog, in ${locale}`, () => {
		test('lists posts, newest first, and shows one with its author, date and products', async ({ page }) => {
			await page.goto(`/${locale}/blog`);
			await expect(cards(page, 'posts')).toHaveCount(6);
			await expect(cards(page, 'posts').first()).toContainText(
				locale === 'en' ? 'How to brew better pour-over at home' : 'Cómo preparar mejor el café de filtro en casa',
			);

			await cards(page, 'posts').first().getByRole('link').first().click();
			await expect(page).toHaveURL(
				locale === 'en' ? /\/en\/blog\/better-pour-over-at-home$/ : /\/es\/blog\/mejor-cafe-de-filtro-en-casa$/,
			);
			await expect(page.getByText(t.blog.by.replace('{name}', 'Ana Ruiz'))).toBeVisible();
			await expect(page.getByText(locale === 'en' ? '20 November 2026' : '20 de noviembre de 2026')).toBeVisible();
			await expect(page.locator('.prose h2').first()).toBeVisible();
			await expect(cards(page, 'products')).toHaveCount(4);
			await expect(page.locator('img.post__cover')).toBeVisible();
		});

		test('lists the posts that mention a product on its page', async ({ page }) => {
			await page.goto(`/${locale}/shop/${locale === 'en' ? 'ethiopia-yirgacheffe' : 'etiopia-yirgacheffe'}`);
			await expect(page.getByRole('heading', { name: t.shop.related })).toBeVisible();
			await expect(cards(page, 'posts').first()).toBeVisible();
		});
	});

	test.describe(`search, in ${locale}`, () => {
		test('finds products and posts in this language only', async ({ page }) => {
			await page.goto(`/${locale}/search`);
			await page.getByLabel(t.search.label).fill(locale === 'en' ? 'ethiopia' : 'etiopía');
			await page.getByRole('button', { name: t.search.button }).click();
			await expect(page).toHaveURL(/q=/);
			await expect(cards(page, 'products').first()).toContainText(locale === 'en' ? 'Ethiopia' : 'Etiopía');

			await page.goto(`/${locale}/search?q=zzzzzz`);
			await expect(page.getByText(t.search.none.replace('{q}', 'zzzzzz'))).toBeVisible();
		});
	});

	test.describe(`contact, in ${locale}`, () => {
		test('sends the form to the CMS and says so', async ({ page }) => {
			await page.goto(`/${locale}/contact`);
			const sent = page.waitForResponse((r) => r.url().endsWith('/api/forms/contact') && r.request().method() === 'POST');
			await page.getByLabel(t.contact.name).fill('Test Customer');
			await page.getByLabel(t.contact.email).fill('customer@example.com');
			await page.getByLabel(t.contact.message).fill('Do you have a grinder for a French press?');
			await page.getByRole('button', { name: t.contact.send }).click();
			expect((await sent).ok()).toBe(true);
			await expect(page.getByRole('status')).toHaveText(t.contact.sent);
		});

		test('says when the CMS refuses it', async ({ page }) => {
			await page.goto(`/${locale}/contact`);
			await page.route('**/api/forms/contact', (route) =>
				route.fulfill({ status: 400, headers: { 'access-control-allow-origin': '*' }, json: { error: 'invalid' } }),
			);
			await page.getByLabel(t.contact.name).fill('Test');
			await page.getByLabel(t.contact.email).fill('customer@example.com');
			await page.getByLabel(t.contact.message).fill('Hello');
			await page.getByRole('button', { name: t.contact.send }).click();
			await expect(alert(page)).toHaveText(t.contact.error);
		});
	});
}

test.describe('pages', () => {
	test('shows a page of the CMS in each language, at its own address', async ({ page }) => {
		for (const [path, heading] of [
			['/en/about-us', 'About us'],
			['/es/sobre-nosotros', 'Sobre nosotros'],
			['/en/terms', 'Terms & conditions'],
			['/es/terminos-y-condiciones', 'Términos y condiciones'],
			['/en/privacy', 'Privacy policy'],
			['/en/cookies', 'Cookies'],
			['/es/envios-y-devoluciones', 'Envíos y devoluciones'],
		] as const) {
			await page.goto(path);
			await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(heading);
			await expect(page.locator('.prose p').first()).toBeVisible();
		}
	});

	test('the FAQ page lists the questions of the CMS', async ({ page }) => {
		await page.goto('/es/preguntas-frecuentes');
		await expect(page.locator('.faq details')).toHaveCount(6);
		await page.locator('.faq summary').first().click();
		await expect(page.locator('.faq details').first()).toContainText('Solo vendemos café en grano');
	});

	test('an address in the wrong language is not found, and so is an unknown language', async ({ page }) => {
		for (const path of ['/en/sobre-nosotros', '/es/about-us', '/fr/shop', '/en/no/such/page']) {
			const res = await page.goto(path);
			expect(res?.status(), path).toBe(404);
		}
		await page.goto('/es/nada');
		await expect(page.getByRole('heading', { name: messages.es.notFound.title })).toBeVisible();
		await expect(page.locator('html')).toHaveAttribute('lang', 'es');
	});
});

test.describe('for search engines', () => {
	test('the sitemap has every page in both languages, with its translations', async ({ request }) => {
		const res = await request.get('/sitemap.xml');
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('xml');
		const xml = await res.text();
		for (const path of [
			'/en/shop/ethiopia-yirgacheffe',
			'/es/shop/etiopia-yirgacheffe',
			'/en/blog/new-the-tasting-box',
			'/es/blog/novedad-la-caja-de-degustacion',
			'/es/sobre-nosotros',
			'/en/contact',
		])
			expect(xml, path).toContain(`${path}</loc>`);
		expect(xml).toContain('hreflang="es"');
		expect(xml).not.toContain('/cart');
	});

	test('robots.txt points to the sitemap', async ({ request }) => {
		const res = await request.get('/robots.txt');
		expect(res.status()).toBe(200);
		expect(await res.text()).toMatch(/Sitemap: https?:\/\/.+\/sitemap\.xml/);
	});
});

test.describe('the CMS', () => {
	test('has the content the sites need, in both languages', async ({ request }) => {
		// a guard for the suite: when it fails, start the CMS and seed it (`pnpm seed`, then `pnpm cms`)
		for (const locale of languages) {
			const res = await request.get(`${cms}/api/products?locale=${locale}&limit=1`);
			expect(res.ok()).toBe(true);
			expect((await res.json()).total).toBe(13);
		}
	});
});
