// The admin's own languages, Arabic written right to left, and the light and dark theme.
import { expect, pageWithToken, test } from './fixtures.ts';

test('the admin switches to Bulgarian and stays on the same page', async ({ page }) => {
	await page.goto('/audit');
	await page.getByRole('navigation', { name: 'Language' }).getByRole('link', { name: 'Български' }).click();
	await expect(page).toHaveURL(/\/bg\/audit$/);
	await expect(page.locator('html')).toHaveAttribute('lang', 'bg');
	await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
	await expect(page.getByRole('heading', { level: 1, name: 'Дневник на промените' })).toBeVisible();
	// links inside keep the language
	await page.getByRole('link', { name: 'Табло', exact: true }).click();
	await expect(page).toHaveURL(/\/bg\/?$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Съдържание' })).toBeVisible();
});

test('Arabic is written right to left', async ({ page }) => {
	await page.goto('/ar/');
	await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
	await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
	await expect(page.getByRole('heading', { level: 1, name: 'المحتوى' })).toBeVisible();
	// the sidebar sits on the right
	const sidebar = page.getByRole('link', { name: 'سجل التدقيق' });
	const box = await sidebar.boundingBox();
	expect(box!.x).toBeGreaterThan((page.viewportSize()!.width) / 2);
	await page.getByRole('navigation', { name: /.+/ }).getByRole('link', { name: 'English' }).first().click();
	await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('the login page is translated too', async ({ browser }) => {
	const page = await pageWithToken(browser);
	await page.goto('/bg/login');
	await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
	await page.goto('/ar/login');
	await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
	await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
	await page.context().close();
});

test('the theme toggles between light and dark, and is remembered', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/');
	const html = page.locator('html');
	await expect(html).not.toHaveClass(/\bdark\b/);
	await page.getByRole('button', { name: 'Toggle theme' }).click();
	await expect(html).toHaveClass(/\bdark\b/);
	await page.reload();
	await expect(html).toHaveClass(/\bdark\b/);
	await page.getByRole('button', { name: 'Toggle theme' }).click();
	await expect(html).not.toHaveClass(/\bdark\b/);
});
