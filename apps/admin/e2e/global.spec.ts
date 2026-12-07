// What changes the whole server, so it runs alone after the rest (the `global` project): the content
// model made in the admin, which restarts the server, and requiring two-factor login for everyone.
import type { Page } from '@playwright/test';
import { createUser, expect, pageWithToken, test, toast, turnOn, unique } from './fixtures.ts';

test.describe.configure({ mode: 'serial' });

/** Saves the collection being edited, past the dialog that says what it changes, and waits for the restart. */
async function save(page: Page, button: string, says?: string) {
	await page.getByRole('button', { name: button }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toBeVisible();
	if (says) await expect(dialog).toContainText(says);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	// back on the list once the restarted server has read the file
	await expect(page).toHaveURL(/\/builder$/, { timeout: 40_000 });
	await expect(page.getByRole('status')).toHaveCount(0);
}

test.describe('content model', () => {
	test('lists the collections written in TypeScript, which it can’t change', async ({ page }) => {
		await page.goto('/builder');
		await expect(page.getByRole('heading', { level: 1, name: 'Content model' })).toBeVisible();
		await expect(page.getByRole('main').last().getByRole('listitem').filter({ hasText: 'Posts' })).toContainText('Written in TypeScript');
		await expect(page.getByRole('main').last().getByRole('link', { name: /Posts/ })).toHaveCount(0);
	});

	test('a collection is made in the admin, and entries are added to it', async ({ page, api }) => {
		await page.goto('/builder');
		await page.getByRole('link', { name: 'New collection' }).click();
		await page.getByRole('textbox', { name: 'Slug' }).fill('notes');
		await page.getByLabel('Name of one').fill('Note');
		await page.getByLabel('Name of many').fill('Notes');
		await page.getByRole('button', { name: 'Add field' }).click();
		const field = page.locator('details').last();
		// the type first: see the bug below
		await field.getByRole('combobox').selectOption('textarea');
		await field.getByLabel('Name', { exact: true }).fill('body');
		await save(page, 'Save');

		await expect(page.getByRole('main').last().getByRole('link', { name: /Notes/ })).toBeVisible();
		// the new collection is in the menu and takes entries
		await page.goto('/');
		await page.getByRole('link', { name: 'Notes' }).first().click();
		await expect(page).toHaveURL(/\/notes$/);
		const note = await api('POST', '/api/notes', { title: unique('First note'), body: 'Some words' });
		await page.reload();
		await expect(page.getByRole('link', { name: note.title })).toBeVisible();
	});

	// BUG: a new field's panel closes as soon as it has a name, hiding its type and settings while they
	// are being filled in: `open={field.name === ''}` in lib/components/SchemaFields.svelte.
	test.fail('a new field stays open while it is named', async ({ page }) => {
		await page.goto('/builder/edit');
		await page.getByRole('button', { name: 'Add field' }).click();
		const field = page.locator('details').last();
		await field.getByLabel('Name', { exact: true }).pressSequentially('summary');
		await expect(field.getByRole('combobox')).toBeVisible({ timeout: 2000 });
	});

	test('a field is renamed, and the entries keep their values', async ({ page, api }) => {
		const note = await api('POST', '/api/notes', { title: unique('Renamed note'), body: 'Kept words' });
		await page.goto('/builder/edit?collection=notes');
		const field = page.locator('details').nth(1);
		await field.locator('summary').click();
		await field.getByLabel('Name', { exact: true }).fill('text');
		await save(page, 'Save', 'body → text: values move to the new name.');
		const after = await api('GET', `/api/notes/${note.id}?draft=1`);
		expect(after.text).toBe('Kept words');
		expect(after.body).toBeUndefined();
	});

	test('a wrong collection is refused before anything is saved', async ({ page }) => {
		await page.goto('/builder/edit');
		await page.getByRole('textbox', { name: 'Slug' }).fill('Not a slug!');
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByRole('alert')).toBeVisible();
		await expect(page.getByRole('alertdialog')).toHaveCount(0);
	});

	test('a collection made in the admin is deleted once it is empty', async ({ page, api }) => {
		await page.goto('/builder/edit?collection=notes');
		await page.getByRole('button', { name: 'Delete collection' }).click();
		await expect(page.getByRole('alert')).toContainText('"notes" has 2 entries, counting the trash; delete them first');

		const { docs } = await api('GET', '/api/notes?draft=1');
		for (const note of docs) {
			await api('DELETE', `/api/notes/${note.id}`);
			await api('DELETE', `/api/trash/notes/${note.id}`);
		}
		await save(page, 'Delete collection');
		await expect(page.getByRole('main').last().getByRole('link', { name: /Notes/ })).toHaveCount(0);
		await page.goto('/');
		await expect(page.getByRole('link', { name: 'Notes' })).toHaveCount(0);
	});
});

test('two-factor login is required for everyone, by an admin who has it', async ({ page, browser, api }) => {
	const checkbox = (p: Page) => p.getByRole('checkbox', { name: 'Require two-factor login for everyone' });
	// an admin without it would lock themself out
	await page.goto('/users');
	await checkbox(page).check();
	await expect(toast(page, 'Turn on two-factor login for your own account first.')).toBeVisible();
	await expect(checkbox(page)).not.toBeChecked();

	const editor = await createUser(api, 'editor');
	const other = await createUser(api, 'admin');
	const admin = await pageWithToken(browser, other.token);
	await turnOn(admin);
	await admin.goto('/users');
	await checkbox(admin).check();
	await expect(toast(admin, 'Two-factor login is now required')).toBeVisible();

	// everyone without it is sent to set it up
	const user = await pageWithToken(browser, editor.token);
	await user.goto('/posts');
	await expect(user).toHaveURL(/\/account$/);
	await expect(user.getByText('An administrator requires two-factor login. Set it up to continue.')).toBeVisible();

	await admin.reload();
	await checkbox(admin).uncheck();
	await expect(toast(admin, 'Two-factor login is no longer required')).toBeVisible();
	await user.goto('/posts');
	await expect(user).toHaveURL(/\/posts$/);
	await admin.context().close();
	await user.context().close();
});
