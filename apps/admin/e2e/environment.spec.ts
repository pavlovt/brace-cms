// The Environment tab of the Configuration section: the variables the server knows with their state, that a secret's
// value never reaches the page, who sees the tab, and the API-key option that lets `brace-cms config diff` read it.
// e2e/serve.mjs sets the two variables cms.config.ts declares in `env`.
import { request } from '@playwright/test';
import { baseURL, createUser, expect, pageWithToken, test, unique } from './fixtures.ts';

/** The value of E2E_SHOP_TOKEN, as serve.mjs sets it. It must not appear anywhere in the page. */
const secretValue = 'tok-e2e-0123456789-do-not-show';

const rowOf = (page: import('@playwright/test').Page, name: string) =>
	page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });

test.describe('environment', () => {
	test('the Environment tab lists the declared variables and what the config needs', async ({ page }) => {
		await page.goto('/configuration');
		await page.getByRole('main').last().getByRole('link', { name: 'Environment', exact: true }).click();
		await expect(page).toHaveURL(/\/configuration\/environment$/);
		await expect(page.getByRole('main').last().getByRole('link', { name: 'Environment', exact: true })).toHaveAttribute(
			'aria-current',
			'page',
		);
		await expect(page.getByText('No problems: every required variable is set and fits its type.')).toBeVisible();
		await expect(page.getByRole('link', { name: 'How the environment is checked' })).toBeVisible();
		// the version of the server is a number, or "Unknown" when the server was not given one
		await expect(page.getByText('brace-cms version')).toBeVisible();
		await expect(page.getByRole('term').filter({ hasText: 'NODE_ENV' })).toBeVisible();

		// a variable the config declares: where, its type, that it is set, its value and its description
		const shop = rowOf(page, 'E2E_SHOP_URL');
		await expect(shop).toContainText('config.env');
		await expect(shop).toContainText('url');
		await expect(shop).toContainText('Set');
		await expect(shop).toContainText('https://shop.e2e.example/api');
		await expect(shop).toContainText('The address of the shop');
		// one of the server's own
		await expect(rowOf(page, 'CMS_DB')).toContainText('core');

		// the values the config needs: a plain one, and a secret that is only said to be there
		const from = rowOf(page, 'email.from');
		await expect(from.getByText('Set', { exact: true })).toBeVisible();
		const github = rowOf(page, 'auth.providers.github.clientSecret');
		await expect(github.getByText('Secret', { exact: true })).toBeVisible();
		await expect(github.getByText('Set', { exact: true })).toBeVisible();
	});

	test('a secret is marked, its value is hidden and appears nowhere in the page', async ({ page, api }) => {
		await page.goto('/configuration/environment');
		const token = rowOf(page, 'E2E_SHOP_TOKEN');
		await expect(token.getByText('Secret', { exact: true })).toBeVisible();
		await expect(token.getByText('Hidden', { exact: true })).toBeVisible();
		await expect(token).toContainText('The token of the shop');
		await expect(token).toContainText('Set');

		// neither the markup the server sent nor the text on screen holds the value, or a part of it
		const html = await page.content();
		const text = await page.locator('body').innerText();
		for (const part of [secretValue, secretValue.slice(0, 12), 'e2e-secret']) {
			expect(html).not.toContain(part);
			expect(text).not.toContain(part);
		}

		// nor does the API's answer, which the page shows as it is
		const status = await api<{ variables: { name: string; set: boolean; value?: string }[] }>(
			'GET',
			'/api/configuration/environment',
		);
		const entry = status.variables.find((v) => v.name === 'E2E_SHOP_TOKEN');
		expect(entry).toMatchObject({ set: true });
		expect(entry).not.toHaveProperty('value');
		expect(JSON.stringify(status)).not.toContain(secretValue);
	});

	test('the settings list the effective feature flags', async ({ page }) => {
		await page.goto('/configuration/environment');
		await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
		await expect(page.getByText('showBanner', { exact: true })).toBeVisible();
		await expect(page.getByText('bannerText', { exact: true })).toBeVisible();
	});

	test('an editor has no Environment tab and the page is not found', async ({ browser, api }) => {
		const editor = await pageWithToken(browser, (await createUser(api, 'editor')).token);
		await editor.goto('/configuration');
		await expect(editor).toHaveURL(/\/configuration\/flags$/);
		await expect(editor.getByRole('main').last().getByRole('link', { name: 'Environment', exact: true })).toHaveCount(
			0,
		);
		await editor.goto('/configuration/environment');
		await expect(editor.getByText('Not found')).toBeVisible();
		await expect(editor.getByText('E2E_SHOP_URL')).toHaveCount(0);
		await editor.context().close();
	});

	test('a role that cannot read the flags finds nothing in Configuration', async ({ browser, api }) => {
		const reviewer = await pageWithToken(browser, (await createUser(api, 'reviewer')).token);
		await reviewer.goto('/configuration/environment');
		await expect(reviewer.getByText('Not found')).toBeVisible();
		await expect(reviewer.getByText('E2E_SHOP_URL')).toHaveCount(0);
		await reviewer.context().close();
	});

	test('a key made with the environment option shows the badge and reads only the environment status', async ({
		page,
		api,
	}) => {
		const name = unique('Diff');
		await page.goto('/keys');
		await page.getByLabel('Name').fill(name);
		const option = page.getByRole('checkbox', { name: /Allow reading the environment status/ });
		await expect(option).not.toBeChecked();
		// the warning says what the key opens
		await expect(page.getByText(/The key can then read which variables are set/)).toBeVisible();
		await option.check();
		await page.getByRole('button', { name: 'Create key' }).click();
		await expect(page.getByText(`Key "${name}" created. Copy it now: it won't be shown again.`)).toBeVisible();
		const key = await page.getByRole('textbox', { name }).inputValue();

		await expect(page.getByRole('row').filter({ hasText: name })).toContainText('Environment');
		// the option is cleared again for the next key
		await expect(option).not.toBeChecked();

		const plain = unique('Plain');
		await api('POST', '/api/keys', { name: plain, access: 'read' });
		await page.reload();
		await expect(page.getByRole('row').filter({ hasText: plain })).not.toContainText('Environment');

		const diff = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${key}` } });
		expect((await diff.get('/api/configuration/environment')).status()).toBe(200);
		// the option opens this route and no other admin route
		expect((await diff.get('/api/keys')).status()).toBe(403);
		await diff.dispose();
	});
});
