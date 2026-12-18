// The question when a page with typing in it is left (UnsavedGuard), on the pages that are not an entry or a file.
import { expect, test } from './fixtures.ts';
import type { Page } from '@playwright/test';

const pages: [name: string, path: string, label: string][] = [
	['the keys page', '/keys', 'Name'],
	['the webhooks page', '/webhooks', 'URL'],
	['the users page', '/users', 'Email'],
	['the redirects page', '/redirects', 'From'],
	['the new automation page', '/automations/new', 'Definition (JSON)'],
];

const leave = (page: Page) => page.locator('[data-sidebar=sidebar]').getByRole('link', { name: 'Dashboard' }).click();

for (const [name, path, label] of pages) {
	test.describe(`on ${name}`, () => {
		test('leaving with something typed asks, and Keep editing keeps the text', async ({ page }) => {
			await page.goto(path);
			const input = page.getByLabel(label, { exact: true }).first();
			await input.fill('typed here');
			await leave(page);
			const asking = page.getByRole('alertdialog', { name: 'Unsaved changes' });
			await expect(asking).toBeVisible();
			await asking.getByRole('button', { name: 'Keep editing' }).click();
			await expect(asking).toBeHidden();
			await expect(page).toHaveURL(new RegExp(`${path}$`));
			await expect(input).toHaveValue('typed here');
		});

		test('Leave without saving leaves', async ({ page }) => {
			await page.goto(path);
			await page.getByLabel(label, { exact: true }).first().fill('typed here');
			await leave(page);
			await page
				.getByRole('alertdialog', { name: 'Unsaved changes' })
				.getByRole('button', { name: 'Leave without saving' })
				.click();
			await expect(page).toHaveURL(/\/$/);
		});

		test('leaving with nothing typed does not ask', async ({ page }) => {
			await page.goto(path);
			await leave(page);
			await expect(page).toHaveURL(/\/$/);
		});
	});
}

// the builder is only changed here, never saved
test('the content model editor asks before it is left with a field added', async ({ page }) => {
	await page.goto('/builder/edit');
	await page.getByRole('button', { name: 'Add field' }).click();
	await leave(page);
	const asking = page.getByRole('alertdialog', { name: 'Unsaved changes' });
	await expect(asking).toBeVisible();
	await asking.getByRole('button', { name: 'Keep editing' }).click();
	await expect(page).toHaveURL(/\/builder\/edit$/);
	await leave(page);
	await page
		.getByRole('alertdialog', { name: 'Unsaved changes' })
		.getByRole('button', { name: 'Leave without saving' })
		.click();
	await expect(page).toHaveURL(/\/$/);
});
