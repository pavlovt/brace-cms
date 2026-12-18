// The admin on a phone: the menu behind its button, pages that fit the screen, and an entry made and saved.
// Only the width of a phone is set, not the browser's mobile emulation, which makes Playwright's clicks wait for a button
// that is far down the page until the test times out.
import type { Page } from '@playwright/test';
import { expect, field, test, unique } from './fixtures.ts';

test.use({ viewport: { width: 375, height: 812 } });

/** How far the page reaches past the right edge of the screen: more than a pixel is something that does not fit. */
const overflow = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the menu is behind its button, which opens it, and a link in it leads to a list', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.getByRole('button', { name: 'Toggle sidebar' }).click();
	const menu = page.getByRole('dialog');
	await expect(menu.getByRole('link', { name: 'Posts' })).toBeVisible();
	await menu.getByRole('link', { name: 'Posts' }).click();
	await expect(page).toHaveURL(/\/posts$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Posts' })).toBeVisible();
});

// Found by these two tests, which are expected to fail until it is fixed (then delete their `test.fail` line):
// the menu stays open over the page after a link in it was used; and the top bar (languages, theme, account, log
// out) is 16 px wider than a 375 px screen on every page, so the log out button is cut off and the page scrolls sideways.
test('the menu closes when a link in it is used', async ({ page }) => {
	test.fail();
	await page.goto('/');
	await page.getByRole('button', { name: 'Toggle sidebar' }).click();
	await page.getByRole('dialog').getByRole('link', { name: 'Posts' }).click();
	await expect(page).toHaveURL(/\/posts$/);
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the dashboard, a list and an entry fit the screen', async ({ page, api }) => {
	test.fail();
	const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Phone') });
	for (const path of ['/', '/posts', `/posts/${id}`]) {
		await page.goto(path);
		expect(await overflow(page), path).toBeLessThanOrEqual(1);
	}
});

test('an entry is made and saved on a narrow screen', async ({ page, api }) => {
	const title = unique('Typed on a phone');
	await page.goto('/posts/new');
	await field(page, 'Title').fill(title);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page).toHaveURL(/\/posts\/[\w-]{8,}$/);
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
	const id = page.url().split('/').pop()!;
	expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe(title);
});
