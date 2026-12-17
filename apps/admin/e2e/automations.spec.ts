// Automations made in the admin: the JSON editor, its checks, a test run, running one from an
// entry, an event that sends email, turning off, export and deleting.
import type { Page } from '@playwright/test';
import { admin, expect, mailsTo, test, toast, unique } from './fixtures.ts';

/** Makes an automation in the editor and returns its page's address. */
async function create(page: Page, definition: object) {
	await page.goto('/automations');
	await page.getByRole('link', { name: 'New automation' }).click();
	await expect(page).toHaveURL(/\/automations\/new$/);
	await page.getByLabel('Definition (JSON)').fill(JSON.stringify(definition, null, 2));
	await page.getByRole('button', { name: 'Save' }).click();
	// a new one opens its own page, and says it is saved
	await expect(page).toHaveURL(/\/automations\/[\w-]{8,}$/);
	await expect(toast(page, 'Saved')).toBeVisible();
	return page.url();
}

test('a manual automation runs from an entry’s page and logs the run', async ({ page, api }) => {
	const name = unique('Feature it');
	const url = await create(page, {
		name,
		as: 'admin',
		on: { event: 'manual', collection: 'posts' },
		do: [{ set: { featured: true } }],
	});
	await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
	await expect(page.getByText('It has not run yet.')).toBeVisible();

	const post = await api('POST', '/api/posts', { title: unique('Manual') });
	await page.goto(`/posts/${post.id}`);
	const section = page.locator('section', { has: page.getByRole('heading', { name: 'Automations' }) });
	await section.getByRole('button', { name }).click();
	await expect(toast(page, 'Started')).toBeVisible();
	await expect.poll(async () => (await api('GET', `/api/posts/${post.id}?draft=1`)).featured).toBe(true);

	await page.goto(url);
	const run = page
		.getByRole('region', { name: 'Runs' })
		.or(page.locator('section', { has: page.getByRole('heading', { name: 'Runs' }) }))
		.first();
	await expect(run.getByText('Succeeded')).toBeVisible();
	await expect(run.getByRole('link', { name: `posts/${post.id}` })).toBeVisible();
});

test('broken JSON and a wrong definition are refused, and the text stays', async ({ page }) => {
	await page.goto('/automations/new');
	await page.getByLabel('Definition (JSON)').fill('{ "name": ');
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page).toHaveURL(/\/automations\/new$/);
	await expect(page.getByLabel('Definition (JSON)')).toHaveValue('{ "name": ');
	await expect(page.getByRole('alert')).toBeVisible();

	const wrong = JSON.stringify({
		name: unique('Wrong'),
		as: 'admin',
		on: { event: 'entry.published', collection: 'nope' },
		do: [],
	});
	await page.getByLabel('Definition (JSON)').fill(wrong);
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page).toHaveURL(/\/automations\/new$/);
	await expect(page.getByRole('alert')).toContainText('on.collection must name a collection');
	await expect(page.getByRole('alert')).toContainText('do must list at least one action');
	await expect(page.getByLabel('Definition (JSON)')).toHaveValue(wrong);
});

test('a test run says what the actions would do, without doing it', async ({ page, api }) => {
	const post = await api('POST', '/api/posts', { title: unique('Tried'), readingTime: 3 });
	await create(page, {
		name: unique('Long reads'),
		as: 'admin',
		on: { event: 'entry.updated', collection: 'posts' },
		if: { readingTime: { gt: 5 } },
		do: [{ set: { featured: true } }],
	});
	await page.getByLabel('Entry id, for automations about entries').fill(post.id);
	await page.getByRole('button', { name: 'Run the test' }).click();
	const result = page.getByRole('status');
	await expect(result.getByText('✗', { exact: false }).first()).toBeVisible();
	await expect(result).toContainText('readingTime');
	await expect(result).toContainText('set');
	expect((await api('GET', `/api/posts/${post.id}?draft=1`)).featured).toBeUndefined();
});

test('an automation on publishing emails the admins', async ({ page, api }) => {
	const word = unique('mailme').split(' ')[1];
	await create(page, {
		name: unique('Tell admins'),
		as: 'admin',
		on: { event: 'entry.published', collection: 'posts' },
		if: { title: { contains: word } },
		do: [{ email: { to: 'role:admin', subject: `Published ${word}`, text: 'A post went live: {{entry.title}}' } }],
	});
	await api('POST', '/api/posts?publish=1', { title: `Post ${word}` });
	await expect
		.poll(async () => (await mailsTo(admin.email)).find((m) => m.subject === `Published ${word}`)?.text, {
			timeout: 10_000,
		})
		.toContain(`Post ${word}`);
});

test('an automation is turned off and on, exported and deleted', async ({ page }) => {
	const name = unique('Toggle me');
	const url = await create(page, {
		name,
		as: 'admin',
		on: { event: 'manual', collection: 'authors' },
		do: [{ publish: true }],
	});

	const download = page.waitForEvent('download');
	await page.getByRole('link', { name: 'Export' }).click();
	const file = await download;
	const text = Buffer.concat(await (await file.createReadStream()).toArray()).toString('utf8');
	expect(JSON.parse(text)).toMatchObject({ name, on: { event: 'manual' } });

	await page.goto('/automations');
	const item = page.getByRole('listitem').filter({ has: page.getByRole('link', { name }) });
	await item.getByRole('button', { name: 'Turn off' }).click();
	await expect(item.getByText('Off', { exact: true })).toBeVisible();
	await item.getByRole('button', { name: 'Turn on' }).click();
	await expect(item.getByText('Off', { exact: true })).toHaveCount(0);

	await page.goto(url);
	await page.getByRole('button', { name: 'Delete' }).click();
	await page.getByRole('alertdialog', { name: 'Are you sure?' }).getByRole('button', { name: 'Delete' }).click();
	await expect(page).toHaveURL(/\/automations$/);
	await expect(page.getByRole('link', { name })).toHaveCount(0);
});
