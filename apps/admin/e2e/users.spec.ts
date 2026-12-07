// Users: invites, roles, password reset links, removing, and the last admin.
import { request } from '@playwright/test';
import { admin, baseURL, createUser, expect, test, toast, unique } from './fixtures.ts';

const email = (prefix: string) => `${unique(prefix).replace(' ', '-')}@example.com`;

test('an invite link is made, shown once, and makes an account with its role', async ({ page, browser }) => {
	const invited = email('new');
	await page.goto('/users');
	const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create invite link' }) });
	await form.getByLabel('Email').fill(invited);
	await form.getByLabel('Role').selectOption('author');
	await page.getByRole('button', { name: 'Create invite link' }).click();
	await expect(page.getByText(`Invite for ${invited} created.`)).toBeVisible();
	const link = await page.getByRole('textbox', { name: 'Invite link' }).inputValue();
	expect(link).toMatch(/\/invite\/[\w-]+$/);

	// listed as open until used
	const invites = page.locator('table').filter({ hasText: 'Expires' });
	await expect(invites.getByRole('row').filter({ hasText: invited })).toContainText('Author');

	const guest = await browser.newContext({ baseURL });
	const other = await guest.newPage();
	await other.goto(link);
	await other.getByLabel('New password').fill('a-new-password');
	await other.getByRole('button', { name: 'Create account' }).click();
	await expect(other).toHaveURL(/\/$/);
	await guest.close();

	await page.reload();
	await expect(invites.getByRole('row').filter({ hasText: invited })).toHaveCount(0);
	await expect(page.getByRole('combobox', { name: `Role: ${invited}` })).toHaveValue('author');
});

test('an invite to an email that has an account is refused', async ({ page }) => {
	await page.goto('/users');
	const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create invite link' }) });
	await form.getByLabel('Email').fill(admin.email);
	await page.getByRole('button', { name: 'Create invite link' }).click();
	await expect(page.getByText('A user with this email already exists')).toBeVisible();
	await expect(form.getByLabel('Email')).toHaveValue(admin.email);
});

test('an open invite is revoked', async ({ page, api }) => {
	const invited = email('revoked');
	const { token } = await api('POST', '/api/users/invites', { email: invited, role: 'editor' });
	await page.goto('/users');
	await page.getByRole('button', { name: `Revoke: ${invited}` }).click();
	await expect(page.getByRole('row').filter({ hasText: invited })).toHaveCount(0);
	const ctx = await request.newContext({ baseURL });
	expect((await ctx.get(`/api/auth/invite/${token}`)).status()).toBe(404);
	await ctx.dispose();
});

test('a user’s role is changed, which changes what they may do', async ({ page, api }) => {
	const user = await createUser(api, 'author');
	await page.goto('/users');
	await page.getByRole('combobox', { name: `Role: ${user.email}` }).selectOption('reviewer');
	await expect(toast(page, 'Role changed')).toBeVisible();
	const me = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${user.token}` } });
	expect((await (await me.get('/api/auth/me')).json()).user.role).toBe('reviewer');
	await me.dispose();
});

test('the last admin can’t stop being one', async ({ page }) => {
	await page.goto('/users');
	const mine = page.getByRole('combobox', { name: `Role: ${admin.email}` });
	await mine.selectOption('editor');
	await expect(toast(page, 'There must be at least one admin.')).toBeVisible();
	// the choice goes back
	await expect(mine).toHaveValue('admin');
});

test('a password reset link is made for a user', async ({ page, api }) => {
	const user = await createUser(api, 'editor');
	await page.goto('/users');
	await page.getByRole('row').filter({ hasText: user.email }).getByRole('button', { name: 'Reset password' }).click();
	await expect(page.getByText(`Password reset link for ${user.email} created.`)).toBeVisible();
	const link = await page.getByRole('textbox', { name: 'Invite link' }).inputValue();

	const guest = await (await page.context().browser()!.newContext({ baseURL })).newPage();
	await guest.goto(link);
	await expect(guest.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
	await guest.getByLabel('New password').fill('reset-by-admin');
	await guest.getByRole('button', { name: 'Set password' }).click();
	await expect(guest).toHaveURL(/\/$/);
	await guest.context().close();
});

test('a user is removed after asking, and their session ends', async ({ page, api }) => {
	const user = await createUser(api, 'editor');
	await page.goto('/users');
	await page.getByRole('button', { name: `Remove user: ${user.email}` }).click();
	const dialog = page.getByRole('alertdialog');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByRole('row').filter({ hasText: user.email })).toHaveCount(1);
	await page.getByRole('button', { name: `Remove user: ${user.email}` }).click();
	await dialog.getByRole('button', { name: 'Remove user' }).click();
	await expect(toast(page, 'User removed')).toBeVisible();
	await expect(page.getByRole('row').filter({ hasText: user.email })).toHaveCount(0);

	const gone = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${user.token}` } });
	expect((await gone.get('/api/auth/me')).status()).toBe(401);
	await gone.dispose();
});

test('the admin’s own row is marked', async ({ page }) => {
	await page.goto('/users');
	await expect(page.getByRole('row').filter({ has: page.getByRole('combobox', { name: `Role: ${admin.email}` }) })).toContainText('(you)');
});
