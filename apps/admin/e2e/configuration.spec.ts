// The Configuration section and its Cache tab: purging the CDN by hand, from the tab and from a collection's
// list, and who sees them. The config sends purges to the e2e inbox (`/hook/purge`), which keeps them.
import { createUser, expect, hooksReceived, pageWithToken, test, toast } from './fixtures.ts';

/** The tags of the purges the CDN has been sent so far, one list per call. */
const purgedTags = async () =>
	(await hooksReceived())
		.filter((h) => h.path === '/hook/purge')
		.map((h) => (JSON.parse(h.body) as { tags: string[] }).tags);

test.describe('configuration', () => {
	test('opens the Cache tab, which says how purging is set up', async ({ page }) => {
		await page.goto('/');
		await page.getByRole('link', { name: 'Configuration' }).click();
		await expect(page).toHaveURL(/\/configuration\/cache$/);
		const main = page.getByRole('main').last();
		await expect(main.getByRole('heading', { name: 'Configuration', level: 1 })).toBeVisible();
		await expect(main.getByRole('link', { name: 'Cache' })).toHaveAttribute('aria-current', 'page');
		await expect(main.getByText('Purging is on: your own server.')).toBeVisible();
		// a tab is a link, so the keyboard reaches it
		await main.getByRole('link', { name: 'Cache' }).focus();
		await expect(main.getByRole('link', { name: 'Cache' })).toBeFocused();
	});

	test('purges everything after asking, and lists the purge', async ({ page }) => {
		const before = (await purgedTags()).filter((tags) => tags.includes('brace')).length;
		await page.goto('/configuration/cache');
		await page.getByRole('button', { name: 'Purge everything' }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Purge everything?' });
		// Cancel sends nothing
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toBeHidden();
		expect((await purgedTags()).filter((tags) => tags.includes('brace')).length).toBe(before);

		await page.getByRole('button', { name: 'Purge everything' }).click();
		await dialog.getByRole('button', { name: 'Purge everything' }).click();
		await expect(toast(page, 'Purge sent')).toBeVisible();
		await expect
			.poll(async () => (await purgedTags()).filter((tags) => tags.includes('brace')).length)
			.toBeGreaterThan(before);

		const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'brace', exact: true }) });
		await expect(row.first()).toBeVisible();
		// the list reloads by itself a moment after the purge was queued
		await expect(row.first()).toContainText('Delivered', { timeout: 15_000 });
	});

	test('purges one collection from its list, after asking', async ({ page }) => {
		await page.goto('/posts');
		await page.getByRole('button', { name: 'Purge cache' }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Purge the cache of Posts?' });
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Purge cache' }).click();
		await expect(toast(page, 'Purge sent')).toBeVisible();
		await expect
			.poll(async () =>
				(await purgedTags()).some((tags) => tags.includes('collection:posts') && tags.includes('list:posts')),
			)
			.toBe(true);
	});

	test('a collection that a CDN does not keep has no purge button', async ({ page }) => {
		await page.goto('/authors');
		await expect(page.getByRole('heading', { name: 'Authors', level: 1 })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Purge cache' })).toHaveCount(0);
	});

	test('a role with the cache permission has the section, and others do not', async ({ browser, api }) => {
		const purger = await pageWithToken(browser, (await createUser(api, 'purger')).token);
		await purger.goto('/');
		await expect(purger.getByRole('link', { name: 'Configuration' })).toBeVisible();
		await expect(purger.getByRole('link', { name: 'Users' })).toHaveCount(0);
		await purger.getByRole('link', { name: 'Configuration' }).click();
		await expect(purger).toHaveURL(/\/configuration\/cache$/);
		await expect(purger.getByRole('button', { name: 'Purge everything' })).toBeVisible();
		await purger.goto('/posts');
		await expect(purger.getByRole('button', { name: 'Purge cache' })).toBeVisible();
		await purger.context().close();

		// an editor reads the flags, so has the section, but not the Cache tab (see flags.spec.ts); a reviewer has neither
		const editor = await pageWithToken(browser, (await createUser(api, 'editor')).token);
		await editor.goto('/');
		await expect(editor.getByRole('link', { name: 'Configuration' })).toBeVisible();
		await editor.goto('/configuration/cache');
		await expect(editor.getByText('Not found')).toBeVisible();
		await editor.goto('/posts');
		await expect(editor.getByRole('button', { name: 'Purge cache' })).toHaveCount(0);
		await editor.context().close();

		const reviewer = await pageWithToken(browser, (await createUser(api, 'reviewer')).token);
		await reviewer.goto('/');
		await expect(reviewer.getByRole('link', { name: 'Configuration' })).toHaveCount(0);
		await reviewer.goto('/configuration/cache');
		await expect(reviewer.getByText('Not found')).toBeVisible();
		await reviewer.goto('/posts');
		await expect(reviewer.getByRole('button', { name: 'Purge cache' })).toHaveCount(0);
		await reviewer.context().close();
	});
});
