// Runs first, on the fresh database: the first-run page makes the admin the other tests use.
import { admin, adminState, expect, test } from './fixtures.ts';

test('the first-run page creates the first admin', async ({ page }) => {
	// with no users, every page leads to the first-run page, and the login page does too
	await page.goto('/posts');
	await expect(page).toHaveURL(/\/setup$/);
	await page.goto('/login');
	await expect(page).toHaveURL(/\/setup$/);
	await expect(page.getByRole('heading', { name: 'Create the first admin' })).toBeVisible();

	await page.getByLabel('Email').fill(admin.email);
	await page.getByLabel('Password').fill(admin.password);
	await page.getByRole('button', { name: 'Create account' }).click();

	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByRole('link', { name: 'Dashboard' })).toBeVisible();
	await page.context().storageState({ path: adminState });

	// once there is an admin, the first-run page is gone
	await page.goto('/setup');
	await expect(page).toHaveURL(/\/$/);
});
