// Releases, which publish and unpublish several entries at once, and redirects.
import { expect, test, toast, unique } from './fixtures.ts';

test('a release is made, filled from entries, and published at once', async ({ page, api }) => {
	const name = unique('Winter season');
	const coming = await api('POST', '/api/posts', { title: unique('Coming') });
	const going = await api('POST', '/api/posts?publish=1', { title: unique('Going') });

	await page.goto('/releases');
	await page.getByRole('textbox', { name: 'Release name' }).fill(name);
	await page.getByRole('button', { name: 'New release' }).click();
	await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
	await expect(page.getByText("No entries yet. Add them from an entry's editor.")).toBeVisible();
	const releasePage = page.url();

	// the entry page adds to it
	for (const [post, action] of [
		[coming, 'publish'],
		[going, 'unpublish'],
	] as const) {
		await page.goto(`/posts/${post.id}`);
		await page.getByLabel('Action').last().selectOption(action);
		await page.getByLabel('Release', { exact: true }).selectOption({ label: name });
		await page.getByRole('button', { name: 'Add to release' }).click();
		await expect(toast(page, 'Added to the release')).toBeVisible();
		await expect(page.getByRole('link', { name })).toBeVisible();
	}

	await page.goto(releasePage);
	await expect(page.getByRole('listitem').filter({ hasText: coming.title })).toContainText('Publish');
	await expect(page.getByRole('listitem').filter({ hasText: going.title })).toContainText('Unpublish');

	await page.getByRole('button', { name: 'Publish now' }).click();
	await expect(page.getByText('Publish everything in this release now?')).toBeVisible();
	await page.getByRole('button', { name: 'Publish', exact: true }).click();
	await expect(toast(page, 'Release published')).toBeVisible();
	expect((await api('GET', `/api/posts/${coming.id}?draft=1`)).status).toBe('published');
	expect((await api('GET', `/api/posts/${going.id}?draft=1`)).status).toBe('draft');

	await page.goto('/releases');
	const done = page.locator('h2', { hasText: 'Published' }).locator('xpath=following-sibling::ul[1]');
	await expect(done.getByRole('link', { name: new RegExp(name) })).toContainText('2 entries');
});

test('a release is scheduled, unscheduled, emptied and deleted', async ({ page, api }) => {
	const release = await api('POST', '/api/releases', { name: unique('Spring') });
	const post = await api('POST', '/api/posts', { title: unique('Later') });
	await api('POST', `/api/releases/${release.id}/items`, { collection: 'posts', id: post.id, action: 'publish' });

	await page.goto(`/releases/${release.id}`);
	await expect(page.getByText('Not scheduled')).toBeVisible();
	await page.getByLabel('When').fill('2030-03-01T08:00');
	await page.getByRole('button', { name: 'Schedule' }).click();
	await expect(toast(page, 'Scheduled')).toBeVisible();
	await expect(page.getByText(/^Publishes .*2030/)).toBeVisible();
	await page.getByRole('button', { name: 'Remove the time' }).click();
	await expect(page.getByText('Not scheduled')).toBeVisible();

	await page.getByRole('listitem').filter({ hasText: post.title }).getByRole('button', { name: 'Remove' }).click();
	await expect(toast(page, 'Removed')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Publish now' })).toBeDisabled();

	await page.getByRole('button', { name: 'Delete release' }).click();
	await expect(page).toHaveURL(/\/releases$/);
	await expect(page.getByRole('link', { name: new RegExp(release.name) })).toHaveCount(0);
});

test('a release name is required', async ({ page }) => {
	await page.goto('/releases');
	await page.getByRole('textbox', { name: 'Release name' }).fill('   ');
	await page.getByRole('button', { name: 'New release' }).click();
	await expect(page).toHaveURL(/\/releases$/);
	await expect(page.getByRole('textbox', { name: 'Release name' })).toHaveAttribute('aria-invalid', 'true');
});

test.describe('redirects', () => {
	test('a redirect is added, is listed by the API, and is deleted', async ({ page, api }) => {
		const from = `/${unique('old').replace(' ', '-')}`;
		await page.goto('/redirects');
		await page.getByLabel('From', { exact: true }).fill(from);
		await page.getByLabel('To', { exact: true }).fill('/new-page');
		await page.getByLabel('Kind', { exact: true }).selectOption('302');
		await page.getByRole('button', { name: 'Add redirect' }).click();
		const row = page.getByRole('row').filter({ hasText: from });
		await expect(row).toContainText('/new-page');
		await expect(row).toContainText('302');
		// the form is empty again for the next one
		await expect(page.getByLabel('From', { exact: true })).toHaveValue('');

		const list = await api('GET', '/api/redirects');
		expect(list.docs ?? list).toEqual(
			expect.arrayContaining([expect.objectContaining({ from, to: '/new-page', status: 302 })]),
		);

		await row.getByRole('button', { name: `Delete: ${from}` }).click();
		await expect(toast(page, 'Deleted')).toBeVisible();
		await expect(page.getByRole('row').filter({ hasText: from })).toHaveCount(0);
	});

	test('a redirect that isn’t a path is refused, and what was typed stays', async ({ page }) => {
		await page.goto('/redirects');
		await page.getByLabel('From', { exact: true }).fill('no-slash');
		await page.getByLabel('To', { exact: true }).fill('/somewhere');
		await page.getByRole('button', { name: 'Add redirect' }).click();
		await expect(page.getByLabel('From', { exact: true })).toHaveAttribute('aria-invalid', 'true');
		await expect(page.getByLabel('From', { exact: true })).toHaveValue('no-slash');
		await expect(page.getByLabel('To', { exact: true })).toHaveValue('/somewhere');
	});

	test('publishing a post under a new path keeps the old one as an automatic redirect', async ({ page, api }) => {
		const slug = unique('moved').replace(' ', '-');
		const post = await api('POST', '/api/posts?publish=1', { title: 'Moved', slug });
		await api('PATCH', `/api/posts/${post.id}?publish=1`, { slug: `${slug}-new` });
		await page.goto('/redirects');
		const row = page
			.getByRole('row')
			.filter({ hasText: `/blog/${slug}` })
			.first();
		await expect(row).toContainText(`/blog/${slug}-new`);
		await expect(row).toContainText('automatic');
	});
});
