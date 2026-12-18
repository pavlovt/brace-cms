// The pages that look after the site rather than its content: the dashboard, the audit log, backups and
// the modules the config loads.
import { request } from '@playwright/test';
import { baseURL, createUser, expect, pageWithToken, test, toast, unique } from './fixtures.ts';

test.describe('dashboard', () => {
	test('lists the collections with their counts, and opens one', async ({ page, api }) => {
		await api('POST', '/api/authors', { name: unique('Counted') });
		const { total } = await api('GET', '/api/authors?draft=1&limit=1');
		await page.goto('/');
		const main = page.getByRole('main').last();
		const card = main.getByRole('link', { name: /^Authors/ });
		// other tests add authors meanwhile
		const shown = Number((await card.innerText()).match(/(\d+) entries/)?.[1]);
		expect(shown).toBeGreaterThanOrEqual(total);
		await expect(main.getByRole('link', { name: /^Site settings/ })).toContainText('One entry');
		await card.click();
		await expect(page).toHaveURL(/\/authors$/);
	});

	test('shows recent changes and what waits for review', async ({ page, api }) => {
		const recent = await api('POST', '/api/posts', { title: unique('Fresh') });
		const waiting = await api('POST', '/api/pages?locale=all', { title: { en: unique('Waiting') } });
		await api('POST', `/api/pages/${waiting.id}/stage`, { stage: 'review' });
		await page.goto('/');
		await expect(
			page.getByRole('region', { name: 'Recently changed' }).getByRole('link', { name: recent.title }),
		).toBeVisible();
		const review = page.getByRole('region', { name: 'Waiting for review' });
		const item = review.getByRole('listitem').filter({ hasText: waiting.title.en });
		await expect(item).toContainText('In review');
		await item.getByRole('link').click();
		await expect(page).toHaveURL(new RegExp(`/pages/${waiting.id}$`));
	});

	test('shows what is scheduled, and the tasks given to the user', async ({ browser, api }) => {
		const user = await createUser(api, 'editor');
		const { users } = await api('GET', '/api/users');
		const id = users.find((u: { email: string }) => u.email === user.email).id;
		const post = await api('POST', '/api/posts', { title: unique('Planned') });
		await api('POST', `/api/posts/${post.id}/schedule`, { action: 'publish', at: '2031-03-04T10:00:00.000Z' });
		const task = unique('Check the facts');
		await api('POST', `/api/posts/${post.id}/comments`, { body: task, task: true, assignee: id });

		const page = await pageWithToken(browser, user.token);
		await page.goto('/');
		const scheduled = page
			.getByRole('region', { name: 'Scheduled' })
			.getByRole('listitem')
			.filter({ hasText: post.title });
		await expect(scheduled).toContainText(/Publishes .*2031/);
		const tasks = page.getByRole('region', { name: 'My tasks' });
		await expect(tasks.getByRole('listitem').filter({ hasText: task })).toContainText(post.title);
		await tasks.getByRole('link', { name: task }).click();
		await expect(page).toHaveURL(new RegExp(`/posts/${post.id}$`));
		await page.context().close();
	});
});

test.describe('audit log', () => {
	test('logs changes to an entry, and the entry’s Activity link shows only them', async ({ page, api }) => {
		const post = await api('POST', '/api/posts', { title: unique('Audited') });
		await api('PATCH', `/api/posts/${post.id}`, { title: `${post.title} again` });
		await page.goto(`/posts/${post.id}`);
		await page.getByRole('link', { name: 'Activity' }).click();
		await expect(page).toHaveURL(/\/audit\?collection=posts&entry=/);
		await expect(page.getByText(`Only the entry posts/${post.id}.`)).toBeVisible();
		const rows = page.getByRole('row').filter({ hasText: 'admin' });
		await expect(rows.filter({ hasText: 'entry.create' })).toHaveCount(1);
		await expect(rows.filter({ hasText: 'entry.update' })).toHaveCount(1);
		await expect(rows.filter({ hasText: 'entry.update' })).toContainText('title');
		// the collection links back to the entry
		await rows.filter({ hasText: 'entry.create' }).getByRole('link', { name: 'posts' }).click();
		await expect(page).toHaveURL(new RegExp(`/posts/${post.id}$`));
	});

	test('filters by action and by who, and the filters are cleared', async ({ page, api }) => {
		const name = unique('Logged key');
		await api('POST', '/api/keys', { name, access: 'read' });
		await page.goto('/audit');
		await page.getByLabel('Action').selectOption('key');
		await page.getByRole('button', { name: 'Search' }).click();
		await expect(page).toHaveURL(/action=key/);
		const actions = await page.getByRole('row').locator('td:nth-child(3)').allInnerTexts();
		expect(actions.length).toBeGreaterThan(0);
		expect(actions.every((a) => a.startsWith('key.'))).toBe(true);

		await page.getByLabel('Who').fill('nobody-logged@example.com');
		await page.getByRole('button', { name: 'Search' }).click();
		await expect(page.getByText('Nothing logged yet.')).toBeVisible();
		await page.getByRole('link', { name: 'Clear filters' }).click();
		await expect(page).toHaveURL(/\/audit$/);
		await expect(page.getByLabel('Who')).toHaveValue('');
	});

	test('clearing the filters resets the Action menu', async ({ page }) => {
		await page.goto('/audit');
		await page.getByLabel('Action').selectOption('key');
		await page.getByRole('button', { name: 'Search' }).click();
		await expect(page).toHaveURL(/action=key/);
		await page.getByRole('link', { name: 'Clear filters' }).click();
		await expect(page).toHaveURL(/\/audit$/);
		await expect(page.getByLabel('Action')).toHaveValue('');
	});

	test('is not for editors', async ({ browser, api }) => {
		const user = await createUser(api, 'editor');
		const site = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${user.token}` } });
		expect((await site.get('/api/audit')).status()).toBe(403);
		await site.dispose();
		const page = await pageWithToken(browser, user.token);
		await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
		await page.context().close();
	});
});

test('a backup is made, downloaded and deleted after asking', async ({ page }) => {
	await page.goto('/backups');
	const before = await page.getByRole('link', { name: /^Download: / }).count();
	await page.getByRole('button', { name: 'Back up now' }).click();
	await expect(toast(page, 'Backup made')).toBeVisible();
	await expect(page.getByRole('link', { name: /^Download: / })).toHaveCount(before + 1);

	const download = page.waitForEvent('download');
	await page
		.getByRole('link', { name: /^Download: / })
		.first()
		.click();
	const file = await download;
	const bytes = Buffer.concat(await (await file.createReadStream()).toArray());
	// an SQLite database
	expect(bytes.subarray(0, 15).toString('latin1')).toBe('SQLite format 3');

	// deleting asks first; the others made by tests are left alone, as only this one is named
	const name = (
		(await page
			.getByRole('link', { name: /^Download: / })
			.first()
			.getAttribute('aria-label')) ?? ''
	).replace('Download: ', '');
	const count = await page.getByRole('link', { name: /^Download: / }).count();
	await page.getByRole('button', { name: `Delete: ${name}` }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Delete this backup?' });
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByRole('link', { name: /^Download: / })).toHaveCount(count);
	await page.getByRole('button', { name: `Delete: ${name}` }).click();
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect(toast(page, 'Deleted')).toBeVisible();
	await expect(page.getByRole('button', { name: `Delete: ${name}` })).toHaveCount(0);
});

test('the modules page says what each module may do', async ({ page }) => {
	await page.goto('/modules');
	const module = page.locator('section', { has: page.getByRole('heading', { name: 'Word count' }) });
	await expect(module).toContainText('Counts the words of a post');
	await expect(module.getByRole('listitem').filter({ hasText: 'Read content' })).toBeVisible();
	await expect(module.getByRole('listitem').filter({ hasText: 'GET /api/word-count' })).toContainText('Signed in');
});
