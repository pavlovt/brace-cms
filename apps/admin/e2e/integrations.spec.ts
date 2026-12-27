// API keys and webhooks: what other programs use to read the content and hear about changes.
import { createHmac } from 'node:crypto';
import { request } from '@playwright/test';
import { baseURL, expect, hookURL, hooksReceived, test, toast, unique } from './fixtures.ts';

test.describe('API keys', () => {
	test('a read-only key for one collection is shown once and works only there', async ({ page, api }) => {
		const name = unique('Website');
		await api('POST', '/api/authors?publish=1', { name: unique('Keyed') });
		await page.goto('/keys');
		await page.getByLabel('Name').fill(name);
		// read only is the default
		await expect(page.getByLabel('Access')).toContainText('Read only');
		await page.getByRole('checkbox', { name: 'Authors' }).check();
		await page.getByRole('button', { name: 'Create key' }).click();
		await expect(page.getByText(`Key "${name}" created. Copy it now: it won't be shown again.`)).toBeVisible();
		const key = await page.getByRole('textbox', { name }).inputValue();

		const row = page.getByRole('row').filter({ hasText: name });
		await expect(row).toContainText('Read only');
		await expect(row).toContainText('Authors');
		await expect(row).toContainText('Never');

		const site = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${key}` } });
		expect((await site.get('/api/authors')).status()).toBe(200);
		expect((await site.get('/api/pages')).status()).toBe(403);
		expect((await site.post('/api/authors', { data: { name: 'Nope' } })).status()).toBe(403);
		await site.dispose();

		await page.reload();
		await expect(page.getByRole('row').filter({ hasText: name })).not.toContainText('Never');
		// the key itself is never shown again
		await expect(page.getByRole('textbox', { name })).toHaveCount(0);
	});

	test('a read and write key can create entries', async ({ page }) => {
		const name = unique('Importer');
		await page.goto('/keys');
		await page.getByLabel('Name').fill(name);
		await page.getByLabel('Access').click();
		await page.getByRole('option', { name: 'Read and write' }).click();
		await page.getByRole('button', { name: 'Create key' }).click();
		const key = await page.getByRole('textbox', { name }).inputValue();
		await expect(page.getByRole('row').filter({ hasText: name })).toContainText('All');

		const site = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${key}` } });
		expect((await site.post('/api/authors', { data: { name: unique('By key') } })).status()).toBe(201);
		await site.dispose();
	});

	test('a key that is refused keeps the access that was picked', async ({ page }) => {
		await page.goto('/keys');
		await page.getByLabel('Access').click();
		await page.getByRole('option', { name: 'Read and write' }).click();
		await page.getByRole('checkbox', { name: 'Authors' }).check();
		const answered = page.waitForResponse((r) => r.url().includes('?/create'));
		// no name
		await page.getByRole('button', { name: 'Create key' }).click();
		await answered;
		await expect(page.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true');
		await expect(page.getByRole('checkbox', { name: 'Authors' })).toBeChecked();
		await expect(page.getByLabel('Access')).toContainText('Read and write');
	});

	test('a key is revoked after asking, and stops working', async ({ page, api }) => {
		const name = unique('Old site');
		const { key } = await api('POST', '/api/keys', { name, access: 'read' });
		await page.goto('/keys');
		await page.getByRole('button', { name: `Revoke: ${name}` }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Revoke this key?' });
		await dialog.getByRole('button', { name: 'Revoke' }).click();
		await expect(toast(page, 'Revoked')).toBeVisible();
		await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);

		const site = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${key}` } });
		expect((await site.get('/api/authors')).status()).toBe(401);
		await site.dispose();
	});
});

test.describe('webhooks', () => {
	const sentTo = async (path: string, event: string) =>
		(await hooksReceived()).filter((h) => h.path === path && h.headers['x-brace-event'] === event);

	test('a webhook hears about publishing, signed with its secret', async ({ page, api }) => {
		const name = unique('Rebuild');
		const path = `/hook/${name.replace(' ', '-')}`;
		await page.goto('/webhooks');
		await page.getByLabel('Name').fill(name);
		await page.getByLabel('URL').fill(`${hookURL.replace('/hook', '')}${path}`);
		await page.getByRole('checkbox', { name: 'Entry published' }).check();
		await page.getByRole('button', { name: 'Add webhook' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		const card = page
			.locator('li, section, article')
			.filter({ has: page.getByRole('heading', { name }) })
			.first();
		await expect(card).toBeVisible();
		const secret = await card.getByLabel('Secret').inputValue();

		const post = await api('POST', '/api/posts?publish=1', { title: unique('Hooked') });
		await expect.poll(async () => (await sentTo(path, 'entry.publish')).length, { timeout: 10_000 }).toBe(1);
		const [hook] = await sentTo(path, 'entry.publish');
		expect(hook.body).toContain(post.id);
		expect(hook.headers['x-brace-signature']).toContain(createHmac('sha256', secret).update(hook.body).digest('hex'));

		// the delivery is in its log
		await page.reload();
		await card.getByText('Deliveries').click();
		await expect(card.getByText('Delivered').first()).toBeVisible();
	});

	test('a test is sent and shown in the log, and the webhook is turned off and deleted', async ({ page }) => {
		const name = unique('Broken');
		await page.goto('/webhooks');
		await page.getByLabel('Name').fill(name);
		await page.getByLabel('URL').fill(`${hookURL}/fail`);
		await page.getByRole('checkbox', { name: 'Entry published' }).check();
		await page.getByRole('button', { name: 'Add webhook' }).click();
		const card = page
			.locator('li, section, article')
			.filter({ has: page.getByRole('heading', { name }) })
			.first();

		await card.getByRole('button', { name: 'Send a test' }).click();
		await expect(toast(page, 'Test sent')).toBeVisible();
		await expect.poll(async () => (await sentTo('/hook/fail', 'ping')).length, { timeout: 10_000 }).toBeGreaterThan(0);
		// the log opens and shows the test, which the receiver refused, waiting for its next try
		const test = card.getByRole('listitem').filter({ hasText: 'Test' }).first();
		await expect(test).toContainText('Retrying');
		await expect(test).toContainText('HTTP 500');
		await expect(test.getByRole('button', { name: 'Resend' })).toBeVisible();
		await test.getByRole('button', { name: 'Resend' }).click();
		await expect(toast(page, 'Sent again')).toBeVisible();

		await card.getByRole('button', { name: 'Turn off' }).click();
		await expect(card.getByText('Off', { exact: true })).toBeVisible();
		await card.getByRole('button', { name: 'Turn on' }).click();
		await expect(card.getByText('Off', { exact: true })).toHaveCount(0);

		await card.getByRole('button', { name: 'Delete' }).click();
		await expect(toast(page, 'Deleted')).toBeVisible();
		await expect(page.getByRole('heading', { name })).toHaveCount(0);
	});

	test('the buttons of a webhook leave the half-filled form above as it was', async ({ page }) => {
		const name = unique('Buttons');
		await page.goto('/webhooks');
		await page.getByLabel('Name').fill(name);
		await page.getByLabel('URL').fill(`${hookURL}/ok`);
		await page.getByRole('checkbox', { name: 'Entry published' }).check();
		await page.getByRole('button', { name: 'Add webhook' }).click();
		const card = page
			.locator('li, section, article')
			.filter({ has: page.getByRole('heading', { name }) })
			.first();
		await expect(card).toBeVisible();

		const half = unique('Half');
		await page.getByLabel('Name').fill(half);
		await page.getByLabel('URL').fill('https://example.com/half');
		await page.getByRole('checkbox', { name: 'Entry unpublished' }).check();
		await card.getByRole('button', { name: 'Send a test' }).click();
		await expect(toast(page, 'Test sent')).toBeVisible();
		await expect(page.getByLabel('Name')).toHaveValue(half);
		await expect(page.getByLabel('URL')).toHaveValue('https://example.com/half');
		await expect(page.getByRole('checkbox', { name: 'Entry unpublished' })).toBeChecked();
		await card.getByRole('button', { name: 'Turn off' }).click();
		await expect(card.getByText('Off', { exact: true })).toBeVisible();
		await expect(page.getByLabel('Name')).toHaveValue(half);
		await expect(page.getByRole('checkbox', { name: 'Entry unpublished' })).toBeChecked();
	});

	test('a webhook needs an http or https address, and what was typed stays', async ({ page }) => {
		const name = unique('Bad address');
		await page.goto('/webhooks');
		await page.getByLabel('Name').fill(name);
		await page.getByLabel('URL').fill('ftp://example.com/hook');
		await page.getByRole('checkbox', { name: 'Entry published' }).check();
		await page.getByRole('button', { name: 'Add webhook' }).click();
		await expect(page.getByLabel('URL')).toHaveAttribute('aria-invalid', 'true');
		await expect(page.getByLabel('Name')).toHaveValue(name);
		await expect(page.getByRole('checkbox', { name: 'Entry published' })).toBeChecked();
	});
});
