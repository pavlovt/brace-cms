// The account page: two-factor login from setting it up to logging in with it, backup codes, an
// admin turning it off for someone, and the passkeys card.
import { createUser, expect, pageWithToken, test, toast, totp, turnOn } from './fixtures.ts';
import type { Page } from '@playwright/test';

/** A virtual authenticator in the page's browser, which answers every passkey question. */
async function authenticator(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
}

async function addPasskey(page: Page, name: string, password: string) {
	await page.goto('/account');
	await page.getByPlaceholder('Your password, to confirm').last().fill(password);
	await page.getByRole('textbox', { name: 'Name, such as Laptop' }).fill(name);
	await page.getByRole('button', { name: 'Add a passkey' }).click();
}

async function passwordStep(page: Page, email: string, password: string) {
	await page.goto('/login');
	await page.getByLabel('Email', { exact: true }).fill(email);
	await page.getByLabel('Password').fill(password);
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
}

test('two-factor login is set up, then asked for after the password', async ({ browser, api }) => {
	const user = await createUser(api, 'editor');
	const page = await pageWithToken(browser, user.token);
	const { secret } = await turnOn(page);
	await page.context().clearCookies();

	await passwordStep(page, user.email, user.password);
	await page.getByLabel('Code', { exact: true }).fill('123456');
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect(page.getByRole('alert')).toHaveText('That code isn’t right. Codes change every 30 seconds.');
	// the code of the next 30 seconds, as the one of now was used to turn it on
	await page.getByLabel('Code', { exact: true }).fill(totp(secret, 30));
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect(page).toHaveURL(/\/$/);
	await page.context().close();
});

test('a backup code logs in once, and turns two-factor login off', async ({ browser, api }) => {
	const user = await createUser(api, 'author');
	const page = await pageWithToken(browser, user.token);
	const { backup } = await turnOn(page);
	await page.context().clearCookies();

	await passwordStep(page, user.email, user.password);
	await page.getByLabel('Code', { exact: true }).fill(backup[0]);
	await page.getByRole('button', { name: 'Log in' }).click();
	await expect(page).toHaveURL(/\/$/);

	await page.goto('/account');
	await expect(page.getByText(`Backup codes left: ${backup.length - 1}`)).toBeVisible();
	// used up
	await page.getByLabel('Code', { exact: true }).fill(backup[0]);
	await page.locator('input[name=password]').first().fill(user.password);
	await page.getByRole('button', { name: 'Turn off' }).click();
	await expect(page.getByRole('alert')).toBeVisible();
	await page.getByLabel('Code', { exact: true }).fill(backup[1]);
	await page.locator('input[name=password]').first().fill(user.password);
	await page.getByRole('button', { name: 'Turn off' }).click();
	await expect(page.getByRole('button', { name: 'Set up' })).toBeVisible();
	await page.context().close();
});

test('the login code step can be started over', async ({ browser, api }) => {
	const user = await createUser(api, 'editor');
	const setup = await pageWithToken(browser, user.token);
	await turnOn(setup);
	await setup.context().close();

	const page = await pageWithToken(browser);
	await passwordStep(page, user.email, user.password);
	await page.getByRole('button', { name: 'Start over' }).click();
	await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
	await page.context().close();
});

test('an admin turns off two-factor login for a user who lost their phone', async ({ page, browser, api }) => {
	const user = await createUser(api, 'editor');
	const own = await pageWithToken(browser, user.token);
	await turnOn(own);
	await own.context().close();

	await page.goto('/users');
	const row = page.getByRole('row').filter({ hasText: user.email });
	await expect(row).toContainText('On');
	await row.getByRole('button', { name: 'Reset two-factor' }).click();
	await expect(toast(page, 'Two-factor login turned off for this user')).toBeVisible();
	await expect(row.getByRole('button', { name: 'Reset two-factor' })).toHaveCount(0);

	// now the password is enough
	const again = await pageWithToken(browser);
	await again.goto('/login');
	await again.getByLabel('Email', { exact: true }).fill(user.email);
	await again.getByLabel('Password').fill(user.password);
	await again.getByRole('button', { name: 'Log in' }).click();
	await expect(again).toHaveURL(/\/$/);
	await again.context().close();
});

test('the account page names the user and links back from the header', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('link', { name: 'Account' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
	await expect(page.getByText('admin@example.com')).toBeVisible();
});

test('a passkey is added with the password, signs in on its own, and is removed', async ({ browser, api }) => {
	const user = await createUser(api, 'editor');
	const page = await pageWithToken(browser, user.token);
	await authenticator(page);
	await addPasskey(page, 'Laptop', user.password);
	await expect(page.getByPlaceholder('Your password, to confirm').last()).toHaveValue('');
	// the card lists it
	await expect(page.getByText('Laptop', { exact: true })).toBeVisible();

	await page.context().clearCookies();
	await page.goto('/login');
	await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
	await expect(page).toHaveURL(/\/$/);

	// removing it asks for the password again
	await page.goto('/account');
	await page.getByPlaceholder('Your password, to confirm').last().fill(user.password);
	await page.getByRole('button', { name: 'Remove' }).click();
	await expect(page.getByText('Laptop', { exact: true })).toHaveCount(0);
	await page.context().close();
});

test('a wrong password adds no passkey and says so', async ({ browser, api }) => {
	const user = await createUser(api, 'editor');
	const page = await pageWithToken(browser, user.token);
	await authenticator(page);
	await addPasskey(page, 'Phone', 'not the password');
	await expect(page.getByRole('alert')).toHaveText('That password is wrong.');
	await page.context().close();
});

test('a passkey answers the code step of two-factor login', async ({ browser, api }) => {
	const user = await createUser(api, 'editor');
	const page = await pageWithToken(browser, user.token);
	await authenticator(page);
	await turnOn(page);
	await addPasskey(page, 'Key', user.password);
	await expect(page.getByPlaceholder('Your password, to confirm').last()).toHaveValue('');
	await page.context().clearCookies();

	await passwordStep(page, user.email, user.password);
	await page.getByRole('button', { name: 'Use a passkey instead' }).click();
	await expect(page).toHaveURL(/\/$/);
	await page.context().close();
});
