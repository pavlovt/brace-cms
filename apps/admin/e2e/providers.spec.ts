// Signing in and linking an account through a provider. The e2e config has GitHub with made-up keys;
// the browser can't resolve github.com (playwright.config.ts), so the tests stop at the request to
// GitHub's authorize address, which is as far as the admin's part goes.
import { expect, test } from './fixtures.ts';

const authorize = /^https:\/\/github\.com\/login\/oauth\/authorize\?.*client_id=e2e-client/;

test.describe('without a session', () => {
	test.use({ storageState: { cookies: [], origins: [] } });

	test('the login page sends the browser to the provider', async ({ page }) => {
		await page.goto('/login');
		const sent = page.waitForRequest(authorize);
		await page.getByRole('link', { name: /GitHub/ }).click();
		const url = (await sent).url();
		expect(url).toContain('code_challenge=');
		expect(url).toContain('state=');
		// the binding that ties the answer to this browser
		expect((await page.context().cookies()).some((c) => c.name === 'brace_oauth' && c.httpOnly)).toBe(true);
	});
});

test('the account page sends the browser to the provider to link it', async ({ page }) => {
	await page.goto('/account');
	const sent = page.waitForRequest(authorize);
	await page.locator('form', { hasText: 'GitHub' }).getByRole('button', { name: 'Link' }).click();
	await sent;
	expect((await page.context().cookies()).some((c) => c.name === 'brace_oauth' && c.httpOnly)).toBe(true);
});
