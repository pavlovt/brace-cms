// The accounts of the site's visitors: the list, search, disabling and deleting.
import { request } from '@playwright/test';
import { baseURL, expect, linkIn, mailTo, test, unique } from './fixtures.ts';

/** Signs a visitor up the way the site does, and verifies the email if asked. */
async function signUp(verify = false) {
	const email = `${unique('visitor').replace(' ', '-')}@example.com`;
	const site = await request.newContext({ baseURL });
	const res = await site.post('/api/visitors/signup', { data: { email, password: 'visitor-password' } });
	expect(res.ok(), await res.text()).toBe(true);
	if (verify) {
		const token = linkIn(await mailTo(email))
			.split('/')
			.pop();
		const confirmed = await site.post('/api/visitors/verify/confirm', { data: { token } });
		expect(confirmed.ok(), await confirmed.text()).toBe(true);
	}
	await site.dispose();
	return email;
}

const login = async (email: string) => {
	const site = await request.newContext({ baseURL });
	const status = (await site.post('/api/visitors/login', { data: { email, password: 'visitor-password' } })).status();
	await site.dispose();
	return status;
};

test('visitors are listed with their state, and found by email', async ({ page }) => {
	const fresh = await signUp();
	const verified = await signUp(true);
	await page.goto('/visitors');
	await expect(page.getByRole('row').filter({ hasText: fresh })).toContainText('Not verified');
	await expect(page.getByRole('row').filter({ hasText: verified })).toContainText('Verified');

	await page.getByRole('searchbox', { name: 'Search by email' }).fill(verified);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByRole('row').filter({ hasText: '@example.com' })).toHaveCount(1);
	await page.getByRole('searchbox', { name: 'Search by email' }).fill('nobody-at-all@example.com');
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByText('No visitors.')).toBeVisible();
});

test('a disabled visitor can’t log in until enabled again', async ({ page }) => {
	const email = await signUp(true);
	expect(await login(email)).toBe(200);
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Disable' }).click();
	await expect(row).toContainText('Disabled');
	expect(await login(email)).not.toBe(200);
	await row.getByRole('button', { name: 'Enable' }).click();
	await expect(row).toContainText('Verified');
	expect(await login(email)).toBe(200);
});

test('a visitor is deleted after asking', async ({ page }) => {
	const email = await signUp();
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Delete' }).click();
	await page.getByRole('alertdialog', { name: 'Are you sure?' }).getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);
});

test('saying no to deleting a visitor keeps them', async ({ page }) => {
	const email = await signUp();
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Delete' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Are you sure?' });
	await expect(dialog).toContainText(email);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toHaveCount(0);
	await page.waitForLoadState('networkidle');
	await page.reload();
	await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(1);
});
