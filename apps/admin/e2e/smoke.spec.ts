// Every page of the admin opens for an admin without an error, and the sidebar leads to it.
import { expect, test } from './fixtures.ts';

const pages: [string, string, RegExp | string][] = [
	['Dashboard', '/', 'Content'],
	['Media', '/media', 'Media'],
	['Releases', '/releases', 'Releases'],
	['Redirects', '/redirects', 'Redirects'],
	['Forms', '/forms', 'Forms'],
	['Trash', '/trash', 'Trash'],
	['Users', '/users', 'Users'],
	['Visitors', '/visitors', 'Visitors'],
	['API keys', '/keys', 'API keys'],
	['Webhooks', '/webhooks', 'Webhooks'],
	['Automations', '/automations', 'Automations'],
	['Content model', '/builder', 'Content model'],
	['Modules', '/modules', 'Modules'],
	['Audit log', '/audit', /Audit/],
	['Backups', '/backups', 'Backups'],
	['Posts', '/posts', 'Posts'],
	['Authors', '/authors', 'Authors'],
	['Pages', '/pages', 'Pages'],
	['Site settings', '/settings/edit', 'Site settings'],
	['Products', '/products', 'Products'],
	['Goods', '/goods', 'Goods'],
	['Orders', '/orders', 'Orders'],
	['Configuration', '/configuration/cache', 'Configuration'],
];

test.describe('every page opens from the sidebar', () => {
	for (const [link, path, heading] of pages) {
		test(link, async ({ page }) => {
			const errors: string[] = [];
			page.on('pageerror', (e) => errors.push(e.message));
			await page.goto('/');
			await page
				.getByRole('navigation')
				.or(page.locator('[data-sidebar=sidebar]'))
				.getByRole('link', { name: link, exact: true })
				.click();
			await expect(page).toHaveURL(new RegExp(`${path === '/' ? '/$' : path + '$'}`));
			await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(heading);
			expect(errors).toEqual([]);
		});
	}
});

test('an unknown page says it is not found', async ({ page }) => {
	const res = await page.goto('/no-such-collection');
	expect(res?.status()).toBe(404);
});

test('a page is sent with the security headers', async ({ page }) => {
	for (const path of ['/posts', '/no-such-collection']) {
		const headers = (await page.goto(path))!.headers();
		expect(headers['x-frame-options'], path).toBe('SAMEORIGIN');
		expect(headers['x-content-type-options'], path).toBe('nosniff');
		expect(headers['referrer-policy'], path).toBe('same-origin');
	}
});

test('a page has one main landmark', async ({ page }) => {
	await page.goto('/posts');
	await expect(page.getByRole('main')).toHaveCount(1, { timeout: 1000 });
});
