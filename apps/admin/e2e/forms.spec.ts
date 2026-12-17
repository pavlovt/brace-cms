// Submissions of the forms visitors send: the list, filters, one submission, export, deleting, and
// the notification email.
import { request } from '@playwright/test';
import { baseURL, expect, mailsTo, test, unique } from './fixtures.ts';

/** Sends the contact form the way a site does: without a session. */
async function submit(body: Record<string, string>) {
	const site = await request.newContext({ baseURL });
	const res = await site.post('/api/forms/contact', { data: body });
	expect(res.ok(), await res.text()).toBe(true);
	await site.dispose();
}

test('submissions are listed, filtered, opened and deleted', async ({ page }) => {
	const word = unique('ferry').split(' ')[1];
	await submit({ name: `Mara ${word}`, email: 'mara@example.com', message: `Is the ${word} running?` });
	await submit({ name: `Jon ${word}`, email: 'jon@example.com', message: 'Hello' });

	await page.goto('/forms');
	await page.getByRole('link', { name: /Contact/ }).click();
	await expect(page).toHaveURL(/\/forms\/contact$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Contact' })).toBeVisible();

	await page.getByRole('combobox', { name: 'Field' }).selectOption('message');
	await page.getByRole('combobox', { name: 'Condition' }).selectOption('contains');
	await page.getByRole('textbox', { name: 'Value' }).fill(word);
	await page.getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByRole('row').filter({ hasText: `Mara ${word}` })).toHaveCount(1);
	await expect(page.getByRole('row').filter({ hasText: `Jon ${word}` })).toHaveCount(0);
	await page.getByRole('link', { name: 'Clear filter' }).click();
	await expect(page.getByRole('row').filter({ hasText: `Jon ${word}` })).toHaveCount(1);

	await page
		.getByRole('row')
		.filter({ hasText: `Mara ${word}` })
		.getByRole('link')
		.first()
		.click();
	await expect(page.getByText(`Is the ${word} running?`)).toBeVisible();
	await page.getByRole('button', { name: 'Delete' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Delete this submission?' });
	await dialog.getByRole('button', { name: 'Delete' }).click();
	// back to the whole list
	await expect(page).toHaveURL(/\/forms\/contact$/);
	await expect(page.getByRole('row').filter({ hasText: `Mara ${word}` })).toHaveCount(0);
	await expect(page.getByRole('row').filter({ hasText: `Jon ${word}` })).toHaveCount(1);
});

test('deleting a submission returns to the filtered list', async ({ page }) => {
	const word = unique('quay').split(' ')[1];
	await submit({ name: `Ana ${word}`, email: 'ana@example.com', message: `Open the ${word}` });
	await submit({ name: `Bo ${word}`, email: 'bo@example.com', message: `Close the ${word}` });
	await submit({ name: `Cy ${word}`, email: 'cy@example.com', message: 'Unrelated' });

	await page.goto('/forms/contact');
	await page.getByRole('combobox', { name: 'Field' }).selectOption('message');
	await page.getByRole('combobox', { name: 'Condition' }).selectOption('contains');
	await page.getByRole('textbox', { name: 'Value' }).fill(word);
	await page.getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByRole('row').filter({ hasText: `Cy ${word}` })).toHaveCount(0);
	await page
		.getByRole('row')
		.filter({ hasText: `Ana ${word}` })
		.getByRole('link')
		.first()
		.click();
	await page.getByRole('button', { name: 'Delete' }).click();
	await page
		.getByRole('alertdialog', { name: 'Delete this submission?' })
		.getByRole('button', { name: 'Delete' })
		.click();
	await expect(page).toHaveURL(/\/forms\/contact\?where/);
	await expect(page.getByRole('row').filter({ hasText: `Bo ${word}` })).toHaveCount(1);
	await expect(page.getByRole('row').filter({ hasText: `Cy ${word}` })).toHaveCount(0);
});

test('submissions are exported as CSV', async ({ page }) => {
	const word = unique('csv').split(' ')[1];
	await submit({ name: `CSV ${word}`, email: 'csv@example.com', message: 'Line one, with a comma' });

	await page.goto('/forms/contact');
	const download = page.waitForEvent('download');
	await page.getByRole('link', { name: 'Export CSV' }).click();
	const file = await download;
	expect(file.suggestedFilename()).toMatch(/\.csv$/);
	const text = await (await file.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
	expect(text.split('\n')[0]).toMatch(/name.*email.*message/i);
	expect(text).toContain(`CSV ${word}`);
	expect(text).toContain('"Line one, with a comma"');
});

test('each submission is emailed to the form’s inbox', async () => {
	const word = unique('mail').split(' ')[1];
	await submit({ name: `Notify ${word}`, email: 'n@example.com', message: 'Please write back' });
	await expect
		.poll(async () => (await mailsTo('inbox@example.com')).some((m) => m.text.includes(`Notify ${word}`)), {
			timeout: 10_000,
		})
		.toBe(true);
});

test('the form list counts the submissions', async ({ page }) => {
	await page.goto('/forms');
	await expect(page.getByRole('link', { name: /Contact/ })).toContainText(/\d+ entries/);
});
