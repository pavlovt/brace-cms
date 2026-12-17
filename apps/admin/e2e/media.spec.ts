// The media library: uploading, the details of a file, search and folders, deleting, and picking
// a file in an entry.
import { expect, png, test, toast, unique, upload } from './fixtures.ts';

const fileName = (prefix: string) => `${unique(prefix).replace(' ', '-')}.png`;

test('files are uploaded by choosing them, and images without alt text are marked', async ({ page }) => {
	const name = fileName('harbour');
	await page.goto('/media');
	await page.getByLabel('choose files').setInputFiles([
		{ name, mimeType: 'image/png', buffer: png() },
		{ name: `${name}.txt`, mimeType: 'text/plain', buffer: Buffer.from('notes') },
	]);
	await expect(page.getByText(`Uploaded ${name}`, { exact: true })).toBeVisible();
	await expect(page.getByText(`Uploaded ${name}.txt`)).toBeVisible();

	const library = page.getByRole('main').getByRole('list').last();
	const image = library.getByRole('button', { name: `${name} No alt text`, exact: true });
	await expect(image).toBeVisible();
	await expect(image.locator('img')).toBeVisible();
	// a file that isn't an image needs no alt text
	await expect(library.getByRole('button', { name: `${name}.txt`, exact: true })).toBeVisible();
});

test('a file’s alt text, folder and tags are edited in its details', async ({ page, api }) => {
	const file = await upload(fileName('valley'));
	const folder = unique('trips').replace(' ', '-');
	await page.goto('/media');
	await page.getByRole('button', { name: file.filename }).click();
	const details = page.getByRole('dialog', { name: file.filename });
	await expect(details).toBeVisible();
	await expect(details.getByText(/^image\/png · \d+ bytes?/)).toBeVisible();

	await details.getByLabel('Alt text').fill('A green valley under a pale sun');
	await details.getByLabel('Folder').fill(folder);
	await details.getByLabel('Tags').fill('summer, green');
	await details.getByRole('button', { name: 'Save' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();

	expect(await api('GET', `/api/media/${file.id}`)).toMatchObject({
		alt: 'A green valley under a pale sun',
		folder,
		tags: ['summer', 'green'],
	});
	await page.keyboard.press('Escape');
	// the alt text is now the image's name, and the mark is gone
	await expect(
		page.getByRole('button', { name: `A green valley under a pale sun ${file.filename}`, exact: true }),
	).toBeVisible();

	// the folder narrows the library
	await page.getByRole('combobox', { name: 'Folder' }).selectOption({ label: `${folder} (1)` });
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
});

test('the details say the type, size and dimensions of an image', async ({ page }) => {
	const file = await upload(fileName('sizes'));
	await page.goto('/media');
	await page.getByRole('button', { name: file.filename }).click();
	await expect(page.getByRole('dialog').getByText(/^image\/png · \d+ bytes · 40 × 30$/)).toBeVisible({ timeout: 2000 });
});

test('the address of a file is copied', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	const file = await upload(fileName('copy'));
	await page.goto('/media');
	await page.getByRole('button', { name: file.filename }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Copy' }).click();
	await expect(toast(page, 'Copied')).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(file.url);
});

test('search finds files by name', async ({ page }) => {
	const file = await upload(fileName('lighthouse'));
	await page.goto('/media');
	await page.getByRole('searchbox', { name: 'Search' }).fill(file.filename.replace('.png', ''));
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
	await page.getByRole('searchbox', { name: 'Search' }).fill('no-such-file-anywhere');
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByText('Nothing matches "no-such-file-anywhere".')).toBeVisible();
});

test('a file is deleted after asking', async ({ page, api }) => {
	const file = await upload(fileName('old'));
	await page.goto('/media');
	await page.getByRole('button', { name: file.filename }).click();
	const details = page.getByRole('dialog');
	await details.getByRole('button', { name: 'Delete file' }).click();
	await details.getByRole('button', { name: 'Cancel' }).click();
	await details.getByRole('button', { name: 'Delete file' }).click();
	await details.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(toast(page, 'Deleted')).toBeVisible();
	await expect(page.getByRole('button', { name: file.filename })).toHaveCount(0);
	await expect(api('GET', `/api/media/${file.id}`)).rejects.toThrow(/404/);
});

test('a file that an entry uses is not deleted, and the entry is shown', async ({ page, api }) => {
	const file = await upload(fileName('used'), 'image/png', png(), 'A used image');
	const title = unique('Uses a file');
	const post = await api('POST', '/api/posts', { title, cover: file.id });
	await page.goto('/media');
	await page.getByRole('button', { name: new RegExp(file.filename) }).click();
	const details = page.getByRole('dialog');
	await details.getByRole('button', { name: 'Delete file' }).click();
	await details.getByRole('button', { name: 'Delete', exact: true }).click();
	const used = details.getByTestId('media-in-use');
	await expect(used).toContainText("can't be deleted while entries use it");
	await expect(used.getByRole('link', { name: title })).toHaveAttribute('href', new RegExp(`/posts/${post.id}$`));
	await expect(used).toContainText('cover');
	// the file is still there
	await expect(api('GET', `/api/media/${file.id}`)).resolves.toMatchObject({ id: file.id });

	// once the entry lets go of it, it can be deleted
	await api('PATCH', `/api/posts/${post.id}`, { cover: null });
	await details.getByRole('button', { name: 'Delete file' }).click();
	await details.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(toast(page, 'Deleted')).toBeVisible();
});

test('an entry picks a file from the library, but not an image without alt text', async ({ page, api }) => {
	const word = unique('pick').split(' ')[1];
	const good = await upload(`${word}-good.png`, 'image/png', png(), 'A good image');
	const bad = await upload(`${word}-bad.png`);
	const post = await api('POST', '/api/posts', { title: unique('Cover') });
	await page.goto(`/posts/${post.id}`);

	await page.getByRole('button', { name: 'Cover' }).click();
	const picker = page.getByRole('dialog', { name: 'Choose a file' });
	await picker.getByRole('searchbox').fill(word);
	await expect(
		picker.getByRole('button', { name: bad.filename }).or(picker.getByTitle(/can't be picked/)),
	).toBeDisabled();
	await picker.getByRole('button', { name: good.filename }).or(picker.getByTitle(good.filename)).click();
	// one file: picking closes the picker
	await expect(picker).toBeHidden();
	await expect(page.getByRole('button', { name: `Remove: ${good.filename}` })).toBeVisible();

	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect((await api('GET', `/api/posts/${post.id}?draft=1&depth=0`)).cover).toBe(good.id);
});
