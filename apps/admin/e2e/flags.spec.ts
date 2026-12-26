// The Flags tab of the Configuration section: switching flags, the confirmation for production flags, new flags, the
// warning for secrets, the export, and what a role that may only read sees. The config lists five flags (see
// cms.config.ts); each test changes its own, as the tests run in parallel on one database.
import { readFile } from 'node:fs/promises';
import { type Api, createUser, expect, pageWithToken, test, toast } from './fixtures.ts';

/** What `GET /api/flags` gives the admin: every flag with a value. */
const live = async (api: Api) => (await api<{ flags: Record<string, unknown> }>('GET', '/api/flags')).flags;

const rowOf = (page: import('@playwright/test').Page, key: string) =>
	page.getByRole('row').filter({ has: page.getByText(key, { exact: true }) });

/** A key no other test uses. */
const newKey = () => `flag${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test.describe('flags', () => {
	test('the Flags tab lists the flags with their badges and descriptions', async ({ page }) => {
		await page.goto('/configuration');
		// the first tab is the Cache tab; the Flags tab is a link next to it
		await page.getByRole('main').last().getByRole('link', { name: 'Flags' }).click();
		await expect(page).toHaveURL(/\/configuration\/flags$/);
		await expect(page.getByRole('main').last().getByRole('link', { name: 'Flags' })).toHaveAttribute(
			'aria-current',
			'page',
		);

		const banner = rowOf(page, 'showBanner');
		await expect(banner.getByText('Show the banner')).toBeVisible();
		await expect(banner.getByText('Public', { exact: true })).toBeVisible();
		await expect(banner.getByRole('switch', { name: 'showBanner' })).toBeVisible();
		await expect(rowOf(page, 'newCheckout').getByText('Production', { exact: true })).toBeVisible();
		// a flag that has no entry yet shows the config's default; no test changes this one, as they do the others
		const secret = rowOf(page, 'webhookSecret');
		await expect(secret.getByText('abc', { exact: true })).toBeVisible();
		await expect(secret.getByText('Default from the config')).toBeVisible();
	});

	test('a switch publishes the change, which GET /api/flags shows', async ({ page, api }) => {
		await page.goto('/configuration/flags');
		const toggle = rowOf(page, 'showBanner').getByRole('switch', { name: 'showBanner' });
		await expect(toggle).not.toBeChecked();
		expect((await live(api)).showBanner).toBe(false);

		// the first change makes the flag's entry
		await toggle.click();
		await expect(toast(page, 'showBanner changed')).toBeVisible();
		await expect.poll(async () => (await live(api)).showBanner).toBe(true);
		await expect(toggle).toBeChecked();
		await expect(rowOf(page, 'showBanner').getByText('Default from the config')).toHaveCount(0);

		// the next one changes it
		await toggle.click();
		await expect.poll(async () => (await live(api)).showBanner).toBe(false);
		await expect(toggle).not.toBeChecked();
		await expect(rowOf(page, 'showBanner').getByText(/by admin@example\.com/)).toBeVisible();
	});

	test('a production flag asks before it changes', async ({ page, api }) => {
		await page.goto('/configuration/flags');
		const toggle = rowOf(page, 'newCheckout').getByRole('switch', { name: 'newCheckout' });
		const dialog = page.getByRole('alertdialog', { name: 'Change newCheckout?' });

		await toggle.click();
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toBeHidden();
		// the switch goes back, and nothing was sent
		await expect(toggle).not.toBeChecked();
		expect((await live(api)).newCheckout).toBe(false);

		await toggle.click();
		await dialog.getByRole('button', { name: 'Change flag' }).click();
		await expect(toast(page, 'newCheckout changed')).toBeVisible();
		await expect.poll(async () => (await live(api)).newCheckout).toBe(true);
		await expect(toggle).toBeChecked();
	});

	test('a text flag is edited in a sheet, and a number is checked before it is sent', async ({ page, api }) => {
		await page.goto('/configuration/flags');
		await rowOf(page, 'bannerText').getByRole('button', { name: 'Edit bannerText' }).click();
		const sheet = page.getByRole('dialog', { name: 'Edit bannerText' });
		await sheet.getByLabel('Value', { exact: true }).fill('Spring sale');
		await sheet.getByRole('button', { name: 'Save' }).click();
		await expect(toast(page, 'bannerText changed')).toBeVisible();
		await expect(sheet).toBeHidden();
		await expect.poll(async () => (await live(api)).bannerText).toBe('Spring sale');
		await expect(rowOf(page, 'bannerText').getByText('Spring sale', { exact: true })).toBeVisible();

		// perPage is a production flag: a number is asked for, and the change is confirmed
		await rowOf(page, 'perPage').getByRole('button', { name: 'Edit perPage' }).click();
		const numberSheet = page.getByRole('dialog', { name: 'Edit perPage' });
		const value = numberSheet.getByLabel('Value', { exact: true });
		await value.fill('many');
		await expect(numberSheet.getByText('Enter a number.')).toBeVisible();
		await expect(numberSheet.getByRole('button', { name: 'Save' })).toBeDisabled();
		await value.fill('24');
		await numberSheet.getByRole('button', { name: 'Save' }).click();
		const confirm = page.getByRole('alertdialog', { name: 'Change perPage?' });
		await expect(confirm).toBeVisible();
		await confirm.getByRole('button', { name: 'Change flag' }).click();
		await expect(toast(page, 'perPage changed')).toBeVisible();
		await expect.poll(async () => (await live(api)).perPage).toBe(24);
		await expect(rowOf(page, 'perPage').getByText('24', { exact: true })).toBeVisible();
	});

	test('a new flag is created and published', async ({ page, api }) => {
		const key = newKey();
		await page.goto('/configuration/flags');
		await page.getByRole('button', { name: 'New flag' }).click();
		const sheet = page.getByRole('dialog', { name: 'New flag' });

		// a key the API would refuse, or a flag that exists, is stopped here
		await sheet.getByLabel('Key', { exact: true }).fill('not a key');
		await expect(sheet.getByText('Use letters, digits and _, starting with a letter, at most 100.')).toBeVisible();
		await expect(sheet.getByRole('button', { name: 'Create flag' })).toBeDisabled();
		await sheet.getByLabel('Key', { exact: true }).fill('showBanner');
		await expect(sheet.getByText('A flag with this key exists already.')).toBeVisible();

		await sheet.getByLabel('Key', { exact: true }).fill(key);
		await sheet.getByLabel('Description').fill('Made in the test');
		await sheet.getByRole('switch', { name: 'Starts on' }).click();
		await sheet.getByRole('button', { name: 'Create flag' }).click();
		await expect(toast(page, `${key} created`)).toBeVisible();
		await expect(sheet).toBeHidden();
		await expect.poll(async () => (await live(api))[key]).toBe(true);
		const row = rowOf(page, key);
		await expect(row.getByText('Made in the test')).toBeVisible();
		await expect(row.getByRole('switch', { name: key })).toBeChecked();
	});

	test('a number flag of the form needs a number, and a text flag is created with its value', async ({ page, api }) => {
		const key = newKey();
		await page.goto('/configuration/flags');
		await page.getByRole('button', { name: 'New flag' }).click();
		const sheet = page.getByRole('dialog', { name: 'New flag' });
		await sheet.getByLabel('Key', { exact: true }).fill(key);
		await sheet.getByLabel('Type', { exact: true }).selectOption('number');
		await expect(sheet.getByText('Enter a number.')).toBeVisible();
		await expect(sheet.getByRole('button', { name: 'Create flag' })).toBeDisabled();
		await sheet.getByLabel('Type', { exact: true }).selectOption('string');
		await sheet.getByLabel('Value', { exact: true }).fill('hello');
		await sheet.getByRole('checkbox', { name: 'Public' }).click();
		await sheet.getByRole('button', { name: 'Create flag' }).click();
		await expect(toast(page, `${key} created`)).toBeVisible();
		await expect.poll(async () => (await live(api))[key]).toBe('hello');
		// public, so a visitor without a token reads it
		const anonymous = await (await page.request.get('/api/flags', { headers: { authorization: '' } })).json();
		expect(anonymous.flags[key]).toBe('hello');
	});

	test('a flag that looks like a secret is warned about, in the list and while typing', async ({ page }) => {
		const warning = 'This value looks like a secret and flags can be public: do not store secrets in flags.';
		await page.goto('/configuration/flags');
		await expect(rowOf(page, 'webhookSecret').getByText(warning)).toBeVisible();
		await expect(rowOf(page, 'bannerText').getByText(warning)).toHaveCount(0);

		await page.getByRole('button', { name: 'New flag' }).click();
		const sheet = page.getByRole('dialog', { name: 'New flag' });
		await sheet.getByLabel('Key', { exact: true }).fill('plainName');
		await sheet.getByLabel('Type', { exact: true }).selectOption('string');
		await sheet.getByLabel('Value', { exact: true }).fill('abc');
		await expect(sheet.getByText(warning)).toHaveCount(0);
		await sheet.getByLabel('Key', { exact: true }).fill('stripeApiKey');
		await expect(sheet.getByText(warning)).toBeVisible();
	});

	test('an entry with unpublished changes is not switched from the list', async ({ page, api }) => {
		const key = newKey();
		// saved as a draft only: publishing it by a switch would publish whatever else the draft holds
		await api('POST', '/api/feature-flags', { key, type: 'boolean', enabled: true });
		await page.goto('/configuration/flags');
		const row = rowOf(page, key);
		await expect(row.getByText('Draft pending')).toBeVisible();
		await expect(row.getByRole('switch', { name: key })).toBeDisabled();
		await expect(row.getByRole('link', { name: `Open the entry of ${key}` })).toBeVisible();
	});

	test('a switch refuses a flag whose draft changed after the page was loaded', async ({ page, api }) => {
		const key = newKey();
		const flag = await api<{ id: string }>('POST', '/api/feature-flags?publish=1', {
			key,
			type: 'boolean',
			enabled: false,
		});
		await page.goto('/configuration/flags');
		const toggle = rowOf(page, key).getByRole('switch', { name: key });
		await expect(toggle).toBeEnabled();
		// someone saves a draft, which the switch would publish with the rest
		await api('PATCH', `/api/feature-flags/${flag.id}`, { enabled: true });
		await toggle.click();
		await expect(toast(page, 'Someone else changed this flag. The list was reloaded.')).toBeVisible();
		expect((await live(api))[key]).toBe(false);
	});

	test('the export downloads the flags as a file', async ({ page }) => {
		await page.goto('/configuration/flags');
		const download = page.waitForEvent('download');
		await page.getByRole('link', { name: 'Export' }).click();
		const file = await download;
		expect(file.suggestedFilename()).toBe('flags.json');
		const body = JSON.parse(await readFile((await file.path())!, 'utf8')) as { flags: { key: string }[] };
		expect(body.flags.map((flag) => flag.key)).toEqual(
			expect.arrayContaining(['showBanner', 'newCheckout', 'bannerText']),
		);
	});

	test('the feature-flags collection is not among the content', async ({ page }) => {
		await page.goto('/');
		await expect(page.getByRole('link', { name: 'Posts' }).first()).toBeVisible();
		await expect(page.getByRole('link', { name: 'Feature flags' })).toHaveCount(0);
	});

	test('an editor sees the flags but cannot change them', async ({ browser, api }) => {
		const editor = await pageWithToken(browser, (await createUser(api, 'editor')).token);
		await editor.goto('/');
		await expect(editor.getByRole('link', { name: 'Feature flags' })).toHaveCount(0);
		await editor.getByRole('link', { name: 'Configuration' }).click();
		// the editor has no Cache tab, so the section opens at the flags
		await expect(editor).toHaveURL(/\/configuration\/flags$/);
		const main = editor.getByRole('main').last();
		await expect(main.getByRole('link', { name: 'Cache' })).toHaveCount(0);
		await expect(main.getByText('You can see the flags but not change them.')).toBeVisible();
		await expect(rowOf(editor, 'showBanner').getByRole('switch', { name: 'showBanner' })).toBeDisabled();
		await expect(rowOf(editor, 'bannerText').getByRole('button', { name: 'Edit bannerText' })).toBeDisabled();
		await expect(editor.getByRole('button', { name: 'New flag' })).toBeDisabled();
		// the export is a read
		await expect(editor.getByRole('link', { name: 'Export' })).toBeVisible();
		await editor.goto('/configuration/cache');
		await expect(editor.getByText('Not found')).toBeVisible();
		await editor.context().close();
	});

	test('a role that cannot read the flags has no Configuration section', async ({ browser, api }) => {
		const reviewer = await pageWithToken(browser, (await createUser(api, 'reviewer')).token);
		await reviewer.goto('/');
		await expect(reviewer.getByRole('link', { name: 'Configuration' })).toHaveCount(0);
		await reviewer.goto('/configuration/flags');
		await expect(reviewer.getByText('Not found')).toBeVisible();
		await reviewer.context().close();
	});
});
