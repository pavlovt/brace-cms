// The list of a collection: search, sorting, pages, columns, saved views, bulk actions, deleting,
// the review stages, the hand-set order, and the trash.
import type { Page } from '@playwright/test';
import { expect, test, toast, unique, type Api } from './fixtures.ts';

const rows = (page: Page) => page.locator('tbody tr');

/** Posts whose titles share a word no other test uses, so a search shows only them. */
async function posts(api: Api, count: number, extra: (i: number) => Record<string, unknown> = () => ({})) {
	const word = unique('batch').split(' ')[1];
	const made = [];
	for (let i = 1; i <= count; i++)
		made.push(await api('POST', '/api/posts', { title: `${word} post ${String(i).padStart(2, '0')}`, ...extra(i) }));
	return { word, made };
}

async function search(page: Page, q: string) {
	await page.getByRole('searchbox', { name: 'Search' }).fill(q);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`q=${q}`));
}

test('search finds entries by title, and says when nothing matches', async ({ page, api }) => {
	const { word } = await posts(api, 3);
	await page.goto('/posts');
	await search(page, word);
	await expect(rows(page)).toHaveCount(3);
	await search(page, `${word}zzz`);
	await expect(page.getByText(`Nothing matches "${word}zzz".`)).toBeVisible();
});

test('a column header sorts the list both ways', async ({ page, api }) => {
	const { word } = await posts(api, 3, (i) => ({ readingTime: i }));
	await page.goto(`/posts?q=${word}`);
	await page.getByRole('details').or(page.locator('details')).filter({ hasText: 'Columns' }).locator('summary').click();
	await page.getByRole('checkbox', { name: 'Reading time (min)' }).check();
	await page.getByRole('button', { name: 'Apply' }).click();
	const header = page.getByRole('columnheader', { name: 'Reading time (min)' });
	await expect(header).toBeVisible();

	await header.getByRole('link').click();
	await expect(header).toHaveAttribute('aria-sort', 'ascending');
	await expect(rows(page).first()).toContainText(`${word} post 01`);
	await header.getByRole('link').click();
	await expect(header).toHaveAttribute('aria-sort', 'descending');
	await expect(rows(page).first()).toContainText(`${word} post 03`);
});

test('long lists have pages', async ({ page, api }) => {
	const { word } = await posts(api, 23);
	await page.goto(`/posts?q=${word}`);
	await expect(rows(page)).toHaveCount(20);
	await expect(page.getByText('Page 1 of 2')).toBeVisible();
	await page.getByRole('link', { name: 'Next' }).click();
	await expect(page.getByText('Page 2 of 2')).toBeVisible();
	await expect(rows(page)).toHaveCount(3);
	await page.getByRole('link', { name: 'Previous' }).click();
	await expect(page.getByText('Page 1 of 2')).toBeVisible();
});

test('a saved view keeps the search, and can be removed', async ({ page, api }) => {
	const { word } = await posts(api, 2);
	await page.goto(`/posts?q=${word}`);
	await page.locator('details').filter({ hasText: 'Save view' }).locator('summary').click();
	const name = unique('View');
	await page.getByRole('textbox', { name: 'Name of the view' }).fill(name);
	await page.getByRole('button', { name: 'Save view' }).click();
	await expect(toast(page, 'View saved')).toBeVisible();

	await page.goto('/posts');
	await page.getByRole('link', { name }).click();
	await expect(rows(page)).toHaveCount(2);
	await page.getByRole('button', { name: `Remove view: ${name}` }).click();
	await expect(page.getByRole('link', { name })).toHaveCount(0);
});

test.describe('bulk actions', () => {
	test('publish, then unpublish, the ticked entries', async ({ page, api }) => {
		const { word, made } = await posts(api, 3);
		await page.goto(`/posts?q=${word}`);
		await page.getByRole('checkbox', { name: 'Select', exact: true }).check();
		await expect(page.getByText('Selected: 3')).toBeVisible();
		await page.getByRole('combobox', { name: 'Actions' }).selectOption('publish');
		await page.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'Done: 3')).toBeVisible();
		for (const post of made) expect((await api('GET', `/api/posts/${post.id}?draft=1`)).status).toBe('published');

		await page.getByRole('checkbox', { name: `Select: ${word} post 02` }).check();
		await page.getByRole('combobox', { name: 'Actions' }).selectOption('unpublish');
		await page.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'Done: 1')).toBeVisible();
		expect((await api('GET', `/api/posts/${made[1].id}?draft=1`)).status).toBe('draft');
	});

	test('set a field on the ticked entries', async ({ page, api }) => {
		const { word, made } = await posts(api, 2);
		await page.goto(`/posts?q=${word}`);
		await page.getByRole('checkbox', { name: 'Select', exact: true }).check();
		await page.getByRole('combobox', { name: 'Actions' }).selectOption('set');
		await page.getByRole('combobox', { name: 'Set a field' }).selectOption('category');
		await page.getByRole('combobox', { name: 'Category' }).selectOption('news');
		await page.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'Done: 2')).toBeVisible();
		for (const post of made) expect((await api('GET', `/api/posts/${post.id}?draft=1`)).category).toBe('news');
	});

	test('entries the change is refused for are counted as not done', async ({ page, api }) => {
		const { word, made } = await posts(api, 2);
		// a guide needs a video, which only the first has
		await api('PATCH', `/api/posts/${made[0].id}`, { video: 'https://example.com/v' });
		await page.goto(`/posts?q=${word}`);
		await page.getByRole('checkbox', { name: 'Select', exact: true }).check();
		await page.getByRole('combobox', { name: 'Actions' }).selectOption('set');
		await page.getByRole('combobox', { name: 'Set a field' }).selectOption('category');
		await page.getByRole('combobox', { name: 'Category' }).selectOption('guide');
		await page.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'Done: 1')).toBeVisible();
		await expect(toast(page, 'Not done: 1')).toBeVisible();
		expect((await api('GET', `/api/posts/${made[1].id}?draft=1`)).category).toBeUndefined();
	});

	test('move the ticked entries to the trash, after asking', async ({ page, api }) => {
		const { word } = await posts(api, 2);
		await page.goto(`/posts?q=${word}`);
		await page.getByRole('checkbox', { name: 'Select', exact: true }).check();
		await page.getByRole('combobox', { name: 'Actions' }).selectOption('trash');
		// saying no keeps them
		await page.getByRole('button', { name: 'Apply' }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Are you sure?' });
		await expect(dialog).toContainText('Move to trash: 2?');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(rows(page)).toHaveCount(2);
		await page.getByRole('button', { name: 'Apply' }).click();
		await dialog.getByRole('button', { name: 'Move to trash' }).click();
		await expect(toast(page, 'Done: 2')).toBeVisible();
		await expect(page.getByText(`Nothing matches "${word}".`)).toBeVisible();
	});
});

test('deleting an entry asks first, and asks again when it is used elsewhere', async ({ page, api }) => {
	const lonely = await api('POST', '/api/authors', { name: unique('Lonely') });
	const used = await api('POST', '/api/authors', { name: unique('Used') });
	await api('POST', '/api/posts', { title: unique('Uses'), author: used.id });

	await page.goto(`/authors?q=${encodeURIComponent(lonely.name)}`);
	await rows(page).getByRole('button', { name: 'Delete' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Delete this entry?' });
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(rows(page)).toHaveCount(1);
	await rows(page).getByRole('button', { name: 'Delete' }).click();
	await dialog.getByRole('button', { name: 'Delete' }).click();
	await expect(toast(page, 'Deleted')).toBeVisible();
	await expect(page.getByRole('link', { name: lonely.name })).toHaveCount(0);

	await page.goto(`/authors?q=${encodeURIComponent(used.name)}`);
	await rows(page).getByRole('button', { name: 'Delete' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
	const referenced = page.getByRole('alertdialog', { name: 'This entry is used elsewhere' });
	await expect(referenced).toBeVisible();
	await referenced.getByRole('button', { name: 'Delete anyway' }).click();
	await expect(toast(page, 'Deleted')).toBeVisible();
});

test('the stages of the review workflow filter the list', async ({ page, api }) => {
	const word = unique('staged').split(' ')[1];
	await api('POST', '/api/pages?locale=all', { title: { en: `${word} draft` } });
	const review = await api('POST', '/api/pages?locale=all', { title: { en: `${word} review` } });
	await api('POST', `/api/pages/${review.id}/stage`, { stage: 'review' });

	await page.goto(`/pages`);
	const stages = page.getByRole('navigation', { name: 'Stage' });
	await stages.getByRole('link', { name: 'In review' }).click();
	await expect(stages.getByRole('link', { name: 'In review' })).toHaveAttribute('aria-current', 'true');
	await expect(rows(page).filter({ hasText: `${word} review` })).toHaveCount(1);
	await expect(rows(page).filter({ hasText: `${word} draft` })).toHaveCount(0);
});

test('entries are found by the status of their translation, and translated together', async ({ page, api }) => {
	const word = unique('langs').split(' ')[1];
	const made = [];
	for (const n of [1, 2]) made.push(await api('POST', '/api/pages?locale=all', { title: { en: `${word} ${n}` } }));

	await page.goto(`/pages?q=${word}`);
	const languages = page.getByRole('navigation', { name: 'Translations' });
	await languages.getByRole('link', { name: /Missing/ }).click();
	await expect(rows(page)).toHaveCount(2);
	await page.getByRole('checkbox', { name: 'Select', exact: true }).check();
	await page.getByRole('combobox', { name: 'Actions' }).selectOption('translate');
	await page.getByRole('button', { name: 'Apply' }).last().click();
	await expect(toast(page, 'Done: 2')).toBeVisible();
	expect((await api('GET', `/api/pages/${made[0].id}?draft=1&locale=all`)).title.bg).toBe(`[bg] ${word} 1`);

	await languages.getByRole('link', { name: /To review/ }).click();
	await expect(rows(page)).toHaveCount(2);
	await languages.getByRole('link', { name: 'Show all entries' }).click();
	await expect(page).not.toHaveURL(/translation=/);
});

test('entries of an orderable collection are moved with the arrow keys', async ({ page, api }) => {
	const a = await api('POST', '/api/pages?locale=all', { title: { en: unique('First') } });
	const b = await api('POST', '/api/pages?locale=all', { title: { en: unique('Second') } });
	await api('POST', `/api/pages/${b.id}/move`, { after: null });
	await api('POST', `/api/pages/${a.id}/move`, { after: null });

	await page.goto('/pages');
	await expect(rows(page).nth(0)).toContainText(a.title.en);
	await page
		.getByRole('button', { name: `Move ${a.title.en}: drag, or use the up and down arrows` })
		.press('ArrowDown');
	await expect(rows(page).nth(0)).toContainText(b.title.en);
	await expect(rows(page).nth(1)).toContainText(a.title.en);
	const list = await api('GET', '/api/pages?sort=order&limit=2&draft=1');
	expect(list.docs.map((d: { id: string }) => d.id)).toEqual([b.id, a.id]);
});

// the trash is shared by everything, so these run one after another
test.describe
	.serial('the trash', () => {
		test('a deleted entry is restored as a draft', async ({ page, api }) => {
			const post = await api('POST', '/api/posts?publish=1', { title: unique('Trashed') });
			await api('DELETE', `/api/posts/${post.id}`);
			await page.goto('/trash');
			await page.getByRole('button', { name: `Restore: ${post.title}` }).click();
			await expect(toast(page, 'Restored as a draft')).toBeVisible();
			expect((await api('GET', `/api/posts/${post.id}?draft=1`)).status).toBe('draft');
		});

		test('an entry is deleted forever, and the trash emptied', async ({ page, api }) => {
			const one = await api('POST', '/api/posts', { title: unique('Gone') });
			const two = await api('POST', '/api/posts', { title: unique('Gone too') });
			await api('DELETE', `/api/posts/${one.id}`);
			await api('DELETE', `/api/posts/${two.id}`);
			await page.goto('/trash');
			await page
				.getByRole('row', { name: new RegExp(one.title) })
				.getByRole('button', { name: 'Delete forever' })
				.click();
			await page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever' }).click();
			await expect(page.getByRole('row', { name: new RegExp(one.title) })).toHaveCount(0);

			await page.getByRole('button', { name: 'Empty the trash' }).click();
			await page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever' }).click();
			await expect(page.getByText('The trash is empty.')).toBeVisible();
		});
	});
