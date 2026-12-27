// The money field: an amount typed as a decimal and stored as a whole number of the smallest unit, with a currency.
import { expect, field, test, toast, unique } from './fixtures.ts';

const newProduct = (api: <T = any>(method: string, path: string, body?: unknown) => Promise<T>, body: object = {}) =>
	api<{ id: string }>('POST', '/api/products', { title: unique('Mug'), ...body });

test('12.50 is typed, stored as 1250 cents, and shown again as 12.50', async ({ page, api }) => {
	const title = unique('Mug');
	await page.goto('/products/new');
	await field(page, 'Title').fill(title);
	await field(page, 'Price').fill('12.50');
	// an amount needs a currency
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Some fields need fixing.')).toBeVisible();
	await expect(page.getByText('Choose a currency.')).toBeVisible();
	await expect(field(page, 'Price')).toHaveAttribute('aria-invalid', 'true');

	await page.getByLabel('Price: Currency').selectOption('EUR');
	await expect(page.getByText('€12.50')).toBeVisible();
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page).toHaveURL(/\/products\/[\w-]{8,}$/);
	const id = page.url().split('/').pop()!;
	expect((await api('GET', `/api/products/${id}?draft=1`)).price).toEqual({ amount: 1250, currency: 'EUR' });

	await page.reload();
	await expect(field(page, 'Price')).toHaveValue('12.50');
	await expect(page.getByLabel('Price: Currency')).toHaveValue('EUR');
	await expect(page.getByText('€12.50')).toBeVisible();

	// the value is changed, and cleared
	await field(page, 'Price').fill('1,234.5');
	await expect(page.getByText('€1,234.50')).toBeVisible();
	await page.getByRole('button', { name: 'Save draft' }).click();
	// the first save's toast may still be on screen, so each save is waited for in the stored entry
	await expect
		.poll(async () => (await api('GET', `/api/products/${id}?draft=1`)).price)
		.toEqual({ amount: 123450, currency: 'EUR' });
	// and the page has loaded what was stored, which would replace a change made at that very moment
	await expect(field(page, 'Price')).toHaveValue('1234.50');
	await field(page, 'Price').fill('');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect.poll(async () => (await api('GET', `/api/products/${id}?draft=1`)).price ?? null).toBeNull();
});

test('what is not an amount is refused, and nothing is stored', async ({ page, api }) => {
	const { id } = await newProduct(api, { price: { amount: 500, currency: 'EUR' } });
	await page.goto(`/products/${id}`);
	const price = field(page, 'Price');
	for (const text of ['abc', '12.345', '12,50', '1.2.3', '1e3']) {
		await price.fill(text);
		await expect(price, text).toHaveAttribute('aria-invalid', 'true');
		await expect(page.getByText('Enter an amount such as 12.50.')).toBeVisible();
	}
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Some fields need fixing.')).toBeVisible();
	expect((await api('GET', `/api/products/${id}?draft=1`)).price).toEqual({ amount: 500, currency: 'EUR' });

	// a currency with no cents takes none
	await price.fill('15');
	await page.getByLabel('Price: Currency').selectOption('JPY');
	await expect(price).not.toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByText('¥15')).toBeVisible();
	await price.fill('15.5');
	await expect(price).toHaveAttribute('aria-invalid', 'true');
	// back to euro: 15.5 is fifteen euro fifty
	await page.getByLabel('Price: Currency').selectOption('EUR');
	await expect(price).not.toHaveAttribute('aria-invalid', 'true');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect((await api('GET', `/api/products/${id}?draft=1`)).price).toEqual({ amount: 1550, currency: 'EUR' });
});

test('the limits of the field are said as money', async ({ page, api }) => {
	const { id } = await newProduct(api);
	await page.goto(`/products/${id}`);
	await page.getByLabel('Price: Currency').selectOption('USD');
	await field(page, 'Price').fill('-1');
	await expect(page.getByText('Must be at least $0.00')).toBeVisible();
	await expect(field(page, 'Price')).toHaveAttribute('aria-invalid', 'true');
	await field(page, 'Price').fill('100000.01');
	await expect(page.getByText('Must be at most $100,000.00')).toBeVisible();
	await field(page, 'Price').fill('100000');
	await expect(page.getByText('Must be at most')).toHaveCount(0);
});

test('a field with one currency asks for the amount only', async ({ page, api }) => {
	const title = unique('Deposit');
	await page.goto('/products/new');
	await field(page, 'Title').fill(title);
	await expect(page.getByLabel('Deposit: Currency')).toHaveCount(0);
	await expect(page.getByText('EUR', { exact: true })).toBeVisible();
	await field(page, 'Deposit').fill('5');
	await expect(page.getByText('€5.00')).toBeVisible();
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page).toHaveURL(/\/products\/[\w-]{8,}$/);
	const id = page.url().split('/').pop()!;
	expect((await api('GET', `/api/products/${id}?draft=1`)).deposit).toEqual({ amount: 500, currency: 'EUR' });
	// another currency through the API is refused
	await expect(api('PATCH', `/api/products/${id}`, { deposit: { amount: 500, currency: 'USD' } })).rejects.toThrow(
		/Must be EUR/,
	);
});

test('typing is kept as unsaved changes, and an autosave stores it', async ({ page, api }) => {
	const { id } = await newProduct(api, { price: { amount: 100, currency: 'EUR' } });
	await page.goto(`/products/${id}`);
	// text that is not an amount yet stops the autosave and asks before leaving
	await field(page, 'Price').fill('9.');
	await field(page, 'Price').fill('9.9x');
	await page.getByRole('link', { name: 'Back to Products' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Unsaved changes' });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Keep editing' }).click();
	await expect(field(page, 'Price')).toHaveValue('9.9x');
	expect((await api('GET', `/api/products/${id}?draft=1`)).price).toEqual({ amount: 100, currency: 'EUR' });

	// an amount is autosaved, and then leaving doesn't ask
	await field(page, 'Price').fill('9.90');
	await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 });
	expect((await api('GET', `/api/products/${id}?draft=1`)).price).toEqual({ amount: 990, currency: 'EUR' });
	await page.getByRole('link', { name: 'Back to Products' }).click();
	await expect(page).toHaveURL(/\/products$/);
});

test('a save over the limit is refused and the refusal is shown next to the field', async ({ page, api }) => {
	const { id } = await newProduct(api);
	await page.goto(`/products/${id}`);
	await page.getByLabel('Price: Currency').selectOption('EUR');
	await field(page, 'Price').fill('100000.01');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(field(page, 'Price')).toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByText('Must be at most €100,000.00')).toBeVisible();
	expect((await api('GET', `/api/products/${id}?draft=1`)).price ?? null).toBeNull();
});

test('the list shows amounts as money, and sorts by them', async ({ page, api }) => {
	const prefix = unique('Sortable').replace(' ', '-');
	await newProduct(api, { title: `${prefix} dear`, price: { amount: 123450, currency: 'EUR' } });
	await newProduct(api, { title: `${prefix} cheap`, price: { amount: 5, currency: 'EUR' } });
	await newProduct(api, { title: `${prefix} yen`, price: { amount: 1500, currency: 'JPY' } });
	await page.goto(`/products?q=${prefix}`);
	await expect(page.getByRole('cell', { name: '€1,234.50' })).toBeVisible();
	await expect(page.getByRole('cell', { name: '€0.05' })).toBeVisible();
	await expect(page.getByRole('cell', { name: '¥1,500' })).toBeVisible();
	await page.getByRole('link', { name: 'Price', exact: true }).click();
	await expect(page).toHaveURL(/sort=price/);
	const titles = () => page.locator('tbody tr td:nth-child(2)').allInnerTexts();
	await expect.poll(titles).toEqual([`${prefix} cheap`, `${prefix} yen`, `${prefix} dear`]);
	await page.getByRole('link', { name: 'Price', exact: true }).click();
	await expect.poll(titles).toEqual([`${prefix} dear`, `${prefix} yen`, `${prefix} cheap`]);
});

test('history compares amounts as text', async ({ page, api }) => {
	const { id } = await newProduct(api, { price: { amount: 1250, currency: 'EUR' } });
	await api('PATCH', `/api/products/${id}`, { price: { amount: 1300, currency: 'EUR' } });
	await page.goto(`/products/${id}`);
	await page.getByRole('button', { name: 'History' }).click();
	const panel = page.getByRole('dialog');
	await expect(panel).toBeVisible();
	await panel.locator('ol button').last().click();
	// only the amount differs, and it is compared as 12.50 EUR and 13.00 EUR rather than as JSON
	await expect(panel.getByText('12.50')).toBeVisible();
	await expect(panel.getByText('13.00')).toBeVisible();
	await expect(panel.getByText('amount')).toHaveCount(0);
});

test.describe('in Arabic, which is written right to left', () => {
	test('the amount stays left to right and keeps its currency beside it', async ({ page, api }) => {
		const { id } = await newProduct(api, {
			price: { amount: 1250, currency: 'EUR' },
			deposit: { amount: 300, currency: 'EUR' },
		});
		await page.goto(`/ar/products/${id}`);
		await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
		const price = field(page, 'Price');
		await expect(price).toHaveValue('12.50');
		await expect(price).toHaveAttribute('dir', 'ltr');
		await expect(page.getByLabel('Price: العملة')).toHaveValue('EUR');
		// the fixed currency sits at the end of the line, after the amount in reading order
		const deposit = field(page, 'Deposit');
		const suffix = page.getByText('EUR', { exact: true });
		const [a, b] = [await deposit.boundingBox(), await suffix.boundingBox()];
		expect(b!.x + b!.width).toBeLessThanOrEqual(a!.x + 1);

		// Arabic digits and separators are read as numbers, and the change is autosaved
		await price.fill('١٣٫٧٥');
		await expect
			.poll(async () => (await api('GET', `/api/products/${id}?draft=1`)).price, { timeout: 10_000 })
			.toEqual({
				amount: 1375,
				currency: 'EUR',
			});
	});

	test('the list shows the amount in the language of the page', async ({ page, api }) => {
		const prefix = unique('Arabic').replace(' ', '-');
		await newProduct(api, { title: prefix, price: { amount: 1250, currency: 'EUR' } });
		await page.goto(`/ar/products?q=${prefix}`);
		await expect(page.getByRole('cell', { name: /12\.50/ })).toContainText('€');
	});
});

test('a variant’s price is typed in its row and stored in cents', async ({ page, api }) => {
	await page.goto('/goods/new');
	await field(page, 'Title').fill(unique('Shirt'));
	await field(page, 'Price').first().fill('20');
	await page.getByRole('button', { name: 'Add a row' }).click();
	const row = page.getByRole('group', { name: 'Variants' });
	await field(row, 'Name').fill('Large');
	await row.getByLabel('Price', { exact: true }).fill('22.50');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page).toHaveURL(/\/goods\/[\w-]{8,}$/);
	const id = page.url().split('/').pop()!;
	const saved = await api('GET', `/api/goods/${id}?draft=1`);
	expect(saved.price).toEqual({ amount: 2000, currency: 'EUR' });
	expect(saved.variants).toMatchObject([{ name: 'Large', price: { amount: 2250, currency: 'EUR' } }]);

	await page.reload();
	await expect(page.getByRole('group', { name: 'Variants' }).getByLabel('Price', { exact: true })).toHaveValue('22.50');
});

test('a SKU another product uses is refused next to the field', async ({ page, api }) => {
	const sku = unique('SKU').replace(' ', '-');
	await api('POST', '/api/goods', { title: unique('First'), price: { amount: 100, currency: 'EUR' }, sku });
	await page.goto('/goods/new');
	await field(page, 'Title').fill(unique('Second'));
	await field(page, 'Price').first().fill('1');
	await page.getByLabel('SKU', { exact: true }).first().fill(sku);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page.getByLabel('SKU', { exact: true }).first()).toHaveAttribute('aria-invalid', 'true');
	await expect(page).toHaveURL(/\/goods\/new$/);
});
