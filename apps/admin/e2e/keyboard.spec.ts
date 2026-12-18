// What a keyboard can do: the focal point, the rich text toolbar and its dialogs, the builder's field
// rows, and the questions that used to be the browser's own (confirm and prompt) and are now dialogs.
import { expect, field, test, toast, unique, upload } from './fixtures.ts';

const fileName = (prefix: string) => `${unique(prefix).replace(' ', '-')}.png`;

test('the focal point moves with the arrow keys, and Enter does not pin it to the corner', async ({ page, api }) => {
	const file = await upload(fileName('focus'));
	await page.goto('/media');
	await page.getByRole('button', { name: file.filename }).click();
	const details = page.getByRole('dialog', { name: file.filename });
	const picker = details.getByRole('button', { name: 'Focal point', exact: true });
	const focalX = details.locator('input[name=focalX]');
	const focalY = details.locator('input[name=focalY]');
	await expect(focalX).toHaveValue('');

	// Enter takes the middle, never the corner a click without a pointer would be
	await picker.focus();
	await page.keyboard.press('Enter');
	await expect(focalX).toHaveValue('0.5');
	await expect(focalY).toHaveValue('0.5');

	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await expect(focalX).toHaveValue('0.52');
	await expect(focalY).toHaveValue('0.54');
	await page.keyboard.press('Shift+ArrowLeft');
	await expect(focalX).toHaveValue('0.42');
	// the position is spoken, and the arrows don't scroll the panel
	await expect(details.getByText('Focal point: 42% from the left, 54% from the top')).toBeAttached();

	await details.getByRole('button', { name: 'Save' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect(await api('GET', `/api/media/${file.id}`)).toMatchObject({ focalX: 0.42, focalY: 0.54 });
});

test('the arrows start from the middle when there is no focal point yet', async ({ page }) => {
	const file = await upload(fileName('arrows'));
	await page.goto('/media');
	await page.getByRole('button', { name: file.filename }).click();
	const details = page.getByRole('dialog', { name: file.filename });
	await details.getByRole('button', { name: 'Focal point', exact: true }).focus();
	await page.keyboard.press('ArrowUp');
	await expect(details.locator('input[name=focalX]')).toHaveValue('0.5');
	await expect(details.locator('input[name=focalY]')).toHaveValue('0.48');
});

test('the builder’s field rows keep their buttons outside the summary', async ({ page }) => {
	await page.goto('/builder/edit');
	await page.getByRole('button', { name: 'Add field' }).click();
	await page.getByRole('button', { name: 'Add field' }).click();
	const rows = page.locator('details');
	// the two new rows are the last two
	const last = (await rows.count()) - 1;
	const [a, b] = [rows.nth(last - 1), rows.nth(last)];
	// a button inside a summary is a control inside a control
	await expect(page.locator('summary button')).toHaveCount(0);

	await a.getByLabel('Name', { exact: true }).fill('first');
	await b.getByLabel('Name', { exact: true }).fill('second');
	// moving a row with the keyboard doesn't open or close any
	const open = () => rows.evaluateAll((all) => all.map((d) => (d as HTMLDetailsElement).open));
	const before = await open();
	await page.getByRole('button', { name: 'Move down: first' }).focus();
	await page.keyboard.press('Space');
	await expect(a.locator('summary')).toContainText('second');
	await expect(b.locator('summary')).toContainText('first');
	expect(await open()).toEqual(before);
	// the summary itself still opens and closes with the keyboard
	await a.locator('summary').focus();
	await page.keyboard.press('Enter');
	expect(await open()).toEqual(before.map((isOpen, n) => (n === last - 1 ? !isOpen : isOpen)));
});

test.describe('the rich text toolbar', () => {
	test('is one tab stop, and the arrow keys move along it', async ({ page, api }) => {
		const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });
		await page.goto(`/posts/${id}`);
		const toolbar = page.getByRole('toolbar', { name: /Body/ });
		const buttons = toolbar.getByRole('button');
		const tabStops = await buttons.evaluateAll((all) => all.filter((b) => (b as HTMLElement).tabIndex === 0).length);
		expect(tabStops).toBe(1);

		await buttons.first().focus();
		await expect(toolbar.getByRole('button', { name: 'Bold' })).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(toolbar.getByRole('button', { name: 'Italic' })).toBeFocused();
		await page.keyboard.press('End');
		await expect(toolbar.getByRole('button', { name: 'Redo' })).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(toolbar.getByRole('button', { name: 'Bold' })).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(toolbar.getByRole('button', { name: 'Redo' })).toBeFocused();

		// Tab leaves the toolbar for the editor, and comes back to the tool last used
		await page.keyboard.press('Tab');
		await expect(page.getByRole('textbox', { name: 'Body' })).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(toolbar.getByRole('button', { name: 'Redo' })).toBeFocused();
	});

	test('the arrows follow the reading direction in Arabic', async ({ page, api }) => {
		const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });
		await page.goto(`/ar/posts/${id}`);
		const buttons = page.getByRole('toolbar').getByRole('button');
		await buttons.first().focus();
		// the line starts on the right, so the left arrow goes on
		await page.keyboard.press('ArrowLeft');
		await expect(buttons.nth(1)).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(buttons.first()).toBeFocused();
	});

	test('a link is asked for in a dialog, and an unsafe one is refused', async ({ page, api }) => {
		const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });
		await page.goto(`/posts/${id}`);
		let native = 0;
		page.on('dialog', (dialog) => {
			native++;
			dialog.dismiss();
		});
		const editor = page.getByRole('textbox', { name: 'Body' });
		await editor.click();
		await page.keyboard.type('Read the docs');
		await page.keyboard.press('Shift+Home');

		await page.getByRole('button', { name: 'Link', exact: true }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Link' });
		await expect(dialog).toBeVisible();
		const address = dialog.getByLabel('Link address (leave empty to remove the link)');
		await address.fill('javascript:alert(1)');
		await dialog.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'Links must start with http://, https://, mailto:, tel: or /.')).toBeVisible();
		await expect(editor.locator('a')).toHaveCount(0);
		// the first dialog is gone before the next one is asked for, or the second click meets it closing
		await expect(dialog).toHaveCount(0);

		// Enter in the box applies it too
		await page.getByRole('button', { name: 'Link', exact: true }).click();
		await dialog.getByLabel('Link address (leave empty to remove the link)').fill('https://example.com/docs');
		await page.keyboard.press('Enter');
		await expect(dialog).toHaveCount(0);
		await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/docs');

		// the dialog starts from the link there is, and empty takes it away
		await editor.locator('a').click();
		await page.getByRole('button', { name: 'Link', exact: true }).click();
		await expect(dialog.getByLabel('Link address (leave empty to remove the link)')).toHaveValue(
			'https://example.com/docs',
		);
		await dialog.getByLabel('Link address (leave empty to remove the link)').fill('');
		await dialog.getByRole('button', { name: 'Apply' }).click();
		await expect(editor.locator('a')).toHaveCount(0);
		expect(native).toBe(0);
	});

	test('an embed is asked for in a dialog, and one that is not a known provider is refused', async ({ page, api }) => {
		const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });
		await page.goto(`/posts/${id}`);
		const editor = page.getByRole('textbox', { name: 'Body' });
		await editor.click();
		await page.getByRole('button', { name: 'Embed a link' }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Embed a link' });
		await dialog.getByLabel('Link to embed').fill('https://example.com/video');
		await dialog.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'Paste a YouTube, Vimeo, Bluesky or Mastodon link')).toBeVisible();
		await expect(editor.locator('.rich-text-embed')).toHaveCount(0);

		await page.getByRole('button', { name: 'Embed a link' }).click();
		await dialog.getByLabel('Link to embed').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
		await dialog.getByRole('button', { name: 'Apply' }).click();
		await expect(editor.locator('.rich-text-embed')).toHaveCount(1);
		// cancelling puts nothing in
		await page.getByRole('button', { name: 'Embed a link' }).click();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(editor.locator('.rich-text-embed')).toHaveCount(1);
	});
});
