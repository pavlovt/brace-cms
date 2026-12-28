// The entry page: every kind of field, saving, publishing, checks, the unsaved-changes question,
// history, schedules, comments, references, the review workflow and localized fields.
import { createUser, expect, field, pageWithToken, png, test, toast, unique, upload, type Api } from './fixtures.ts';
import type { Page } from '@playwright/test';

/** Picks an option of a select field, or of a relation to one entry. */
async function choose(page: Page, label: string, option: string) {
	await field(page, label).click();
	await page.getByRole('option', { name: option, exact: true }).click();
}

const newPost = (api: Api, body: Record<string, unknown> = {}) =>
	api<{ id: string }>('POST', '/api/posts', { title: unique('Post'), ...body });

test('a new entry is saved as a draft, then published and unpublished', async ({ page, api }) => {
	const title = unique('Harbour');
	await page.goto('/posts');
	await page.getByRole('link', { name: 'New Post' }).click();
	await expect(page).toHaveURL(/\/posts\/new$/);

	// a required field left empty
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(
		page
			.getByText('Some fields need fixing.')
			.or(page.getByText(/required/i))
			.first(),
	).toBeVisible();
	await expect(page).toHaveURL(/\/posts\/new$/);

	await field(page, 'Title').fill(title);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page).toHaveURL(/\/posts\/[\w-]{8,}$/);
	await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
	await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
	const id = page.url().split('/').pop()!;
	const saved = await api('GET', `/api/posts/${id}?draft=1`);
	expect(saved.title).toBe(title);
	// a slug is made from the title
	expect(saved.slug).toBe(title.toLowerCase().replace(' ', '-'));

	await page.getByRole('button', { name: 'Publish' }).click();
	await expect(toast(page, 'Published')).toBeVisible();
	expect((await api('GET', `/api/posts/${id}?draft=1`)).status).toBe('published');

	await page.getByRole('button', { name: 'Unpublish' }).click();
	await expect(toast(page, 'Unpublished')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Unpublish' })).toHaveCount(0);
});

test('every kind of field of a post is saved', async ({ page, api }) => {
	const author = await api('POST', '/api/authors?publish=1', { name: unique('Mara') });
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);

	await field(page, 'Title').fill('A morning at the harbour');
	await field(page, 'Reading time (min)').fill('6');
	await page.getByLabel('Published on').fill('2026-11-20');
	await page.getByLabel('Featured').check();
	await choose(page, 'Author', author.name);
	await choose(page, 'Category', 'News');

	// tags: Enter adds one, the cross removes it
	const tags = page.getByPlaceholder('Type a tag and press Enter');
	for (const tag of ['coast', 'boats', 'fish']) {
		await tags.fill(tag);
		await tags.press('Enter');
	}
	await page.getByRole('button', { name: 'Remove: boats' }).click();

	// a group
	const seo = page.getByRole('group', { name: 'SEO' });
	await seo.getByLabel('Title').fill('Morning at the harbour');
	await seo.getByLabel('Description').fill('Nets, coffee and copper light.');
	await expect(page.getByText('How a search result may look')).toBeVisible();

	// an array: add, fill, reorder, remove
	const credits = page.getByRole('group', { name: 'Credits' });
	for (const role of ['Words', 'Photos', 'Map']) {
		await credits.getByRole('button', { name: 'Add a row' }).click();
		await credits.getByLabel('Role').last().fill(role);
	}
	await credits.getByRole('button', { name: 'Move up' }).nth(1).click();
	await credits.getByRole('button', { name: 'Remove row 3' }).click();

	// blocks of two kinds
	const content = page.getByRole('group', { name: 'Page content' });
	await content.getByRole('button', { name: 'Hero' }).click();
	await content.getByLabel('Heading').fill('Where the day starts early');
	await content.getByRole('button', { name: 'Quote' }).click();
	await content.getByLabel('Text').fill('You learn the tides first.');

	// rich text
	const body = page.getByRole('textbox', { name: 'Body' });
	await body.click();
	await body.pressSequentially('The harbour wakes slowly.');

	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();

	const doc = await api('GET', `/api/posts/${id}?draft=1&depth=0`);
	expect(doc).toMatchObject({
		title: 'A morning at the harbour',
		readingTime: 6,
		publishedOn: '2026-11-20',
		featured: true,
		author: author.id,
		category: 'news',
		topics: ['coast', 'fish'],
		seo: { title: 'Morning at the harbour', description: 'Nets, coffee and copper light.' },
		credits: [{ role: 'Photos' }, { role: 'Words' }],
		content: [
			{ blockType: 'hero', heading: 'Where the day starts early' },
			{ blockType: 'quote', text: 'You learn the tides first.' },
		],
	});
	expect(JSON.stringify(doc.body)).toContain('The harbour wakes slowly.');
	// the slug was made from the first title, and stays
	expect(doc.slug).toMatch(/^post-/);

	// and the page shows it all again after a reload
	await page.reload();
	await expect(field(page, 'Reading time (min)')).toHaveValue('6');
	await expect(credits.getByLabel('Role').first()).toHaveValue('Photos');
	await expect(page.getByRole('button', { name: 'Remove: fish' })).toBeVisible();
});

test('a field shown on a condition is checked only when shown', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await expect(field(page, 'Video')).toHaveCount(0);
	await choose(page, 'Category', 'Guide');
	await expect(field(page, 'Video')).toBeVisible();

	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Some fields need fixing.')).toBeVisible();
	await expect(field(page, 'Video')).toHaveAttribute('aria-invalid', 'true');

	await field(page, 'Video').fill('https://example.com/v/1');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect((await api('GET', `/api/posts/${id}?draft=1`)).video).toBe('https://example.com/v/1');
});

test('the server’s checks are shown next to the field', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await field(page, 'Reading time (min)').fill('-3');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(field(page, 'Reading time (min)')).toHaveAttribute('aria-invalid', 'true');
	// what was typed stays
	await expect(field(page, 'Reading time (min)')).toHaveValue('-3');
});

test.describe('unsaved changes', () => {
	test('leaving asks first, and keep editing stays', async ({ page, api }) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		await field(page, 'Title').fill('Changed, not saved');
		await page.getByRole('link', { name: 'Back to Posts' }).click();
		const dialog = page.getByRole('alertdialog', { name: 'Unsaved changes' });
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Keep editing' }).click();
		await expect(page).toHaveURL(new RegExp(`/posts/${id}$`));
		await expect(field(page, 'Title')).toHaveValue('Changed, not saved');
	});

	test('leave without saving drops the changes', async ({ page, api }) => {
		const { id } = await newPost(api, { title: 'Kept title' });
		await page.goto(`/posts/${id}`);
		await field(page, 'Title').fill('Dropped title');
		await page.getByRole('link', { name: 'Back to Posts' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Leave without saving' }).click();
		await expect(page).toHaveURL(/\/posts$/);
		expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe('Kept title');
	});

	test('save draft in the question saves, then leaves', async ({ page, api }) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		await field(page, 'Title').fill('Saved on the way out');
		await page.getByRole('link', { name: 'Back to Posts' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Save draft' }).click();
		await expect(page).toHaveURL(/\/posts$/);
		expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe('Saved on the way out');
	});

	test('a comment posted meanwhile does not make the edits count as stored', async ({ page, api }) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		// the autosave can't store it, so only the question can save it
		await page.route(/\/autosave$/, (route) => route.abort('failed'));
		await field(page, 'Title').fill('Typed, then a comment');
		const comments = page.locator('section', { has: page.getByRole('heading', { name: 'Comments' }) });
		await comments.getByPlaceholder('Write a comment').fill('A note.');
		await comments.getByRole('button', { name: 'Add' }).click();
		await expect(comments.getByText('A note.')).toBeVisible();
		await expect(field(page, 'Title')).toHaveValue('Typed, then a comment');
		await page.getByRole('link', { name: 'Back to Posts' }).click();
		await expect(page.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeVisible();
	});

	test('changes stored by the autosave do not ask', async ({ page, api }) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		await field(page, 'Title').fill('Autosaved title');
		await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 });
		expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe('Autosaved title');
		await page.getByRole('link', { name: 'Back to Posts' }).click();
		await expect(page).toHaveURL(/\/posts$/);
	});
});

test('history shows earlier versions and restores one', async ({ page, api }) => {
	const { id } = await newPost(api, { title: 'First title' });
	await api('PATCH', `/api/posts/${id}`, { title: 'Second title' });
	await page.goto(`/posts/${id}`);
	await page.getByRole('button', { name: 'History' }).click();
	const panel = page.getByRole('dialog');
	await expect(panel).toBeVisible();
	await panel.locator('ol button').last().click();
	await expect(panel.getByText('First title')).toBeVisible();
	await panel.getByRole('button', { name: /Restore/ }).click();
	await expect(field(page, 'Title')).toHaveValue('First title');
});

test('a save over a change made since the page was opened is refused', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await field(page, 'Title').fill(unique('Mine'));
	const theirs = unique('Theirs');
	await api('PATCH', `/api/posts/${id}`, { title: theirs });
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page.getByText(/changed since you opened it/).first()).toBeVisible();
	expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe(theirs);
});

test('publishing can be scheduled and the schedule cancelled', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	const schedule = page.locator('section', { has: page.getByRole('heading', { name: 'Schedule' }) });
	await schedule.getByLabel('Action').selectOption('publish');
	await schedule.getByLabel('When').fill('2030-01-02T09:30');
	await schedule.getByRole('button', { name: 'Schedule' }).click();
	await expect(toast(page, 'Scheduled')).toBeVisible();
	await expect(schedule.getByText(/2030/)).toBeVisible();
	expect(
		(await api('GET', `/api/posts/${id}/schedule`)).length ??
			(await api('GET', `/api/posts/${id}/schedule`)).docs?.length,
	).toBe(1);

	await schedule.getByRole('button', { name: 'Cancel' }).click();
	await expect(schedule.getByText(/2030/)).toHaveCount(0);
});

test('comments and tasks on an entry', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	const comments = page.locator('section', { has: page.getByRole('heading', { name: 'Comments' }) });
	await comments.getByPlaceholder('Write a comment').fill('Check the ferry times.');
	await comments.getByText('As a task').click();
	await comments.getByRole('button', { name: 'Add' }).click();
	await expect(comments.getByText('Check the ferry times.')).toBeVisible();

	await comments.getByRole('button', { name: 'Done' }).click();
	await expect(comments.getByText('Check the ferry times.')).toHaveAttribute('data-done', 'true');
	await comments.getByRole('button', { name: 'Delete' }).click();
	await expect(comments.getByText('Check the ferry times.')).toHaveCount(0);
});

test('an entry lists the entries that point to it', async ({ page, api }) => {
	const author = await api('POST', '/api/authors', { name: unique('Jon') });
	await page.goto(`/authors/${author.id}`);
	await expect(page.getByText('Nothing points to this entry.')).toBeVisible();
	const post = await newPost(api, { author: author.id });
	await page.reload();
	const usedIn = page.locator('section', { has: page.getByRole('heading', { name: 'Used in' }) });
	await expect(usedIn.getByRole('link', { name: post.title as string })).toBeVisible();
	await usedIn.getByRole('link').first().click();
	await expect(page).toHaveURL(new RegExp(`/posts/${post.id}$`));
});

test('a single entry, such as the site settings, is edited in place', async ({ page, api }) => {
	const name = unique('Harbour Notes');
	await page.goto('/settings/edit');
	await field(page, 'Site name').fill(name);
	await page.getByRole('button', { name: 'Publish' }).click();
	await expect(toast(page, 'Published')).toBeVisible();
	expect((await api('GET', '/api/settings')).siteName).toBe(name);
});

test('the review workflow decides when an entry can be published', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('About') } });
	await page.goto(`/pages/${entry.id}`);
	await expect(page.getByText('Stage: Draft')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled();
	await expect(page.getByText('Can be published once it is at “Approved”.')).toBeVisible();

	await page.getByLabel('Move to stage').selectOption('approved');
	await page.getByRole('button', { name: 'Move', exact: true }).click();
	await expect(toast(page, 'Moved')).toBeVisible();
	await expect(page.getByText('Stage: Approved')).toBeVisible();
	await page.getByRole('button', { name: 'Publish' }).click();
	await expect(toast(page, 'Published')).toBeVisible();
});

test('localized fields have a value per locale', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: 'About us' } });
	await page.goto(`/pages/${entry.id}`);
	await page.getByRole('button', { name: /Bulgarian/ }).click();
	await field(page, 'Title').fill('За нас');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	const doc = await api('GET', `/api/pages/${entry.id}?draft=1&locale=all`);
	expect(doc.title).toEqual({ en: 'About us', bg: 'За нас' });
});

test('a machine translation is reviewed, and what went out of date is translated again', async ({ page, api }) => {
	const about = unique('About');
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: about }, summary: { en: 'Who we are' } });
	const stored = () => api('GET', `/api/pages/${entry.id}?draft=1&locale=all`);
	await page.goto(`/pages/${entry.id}`);
	await page.getByRole('button', { name: /Bulgarian/ }).click();
	await expect(page.getByText('Text in English').first()).toBeVisible();
	await page.getByRole('button', { name: 'Translate from English' }).click();
	await expect(toast(page, 'Translated')).toBeVisible();
	await expect(field(page, 'Title')).toHaveValue(`[bg] ${about}`);

	// one field, then the rest
	await page.getByRole('button', { name: 'Mark as reviewed: Title' }).click();
	await expect(toast(page, 'Marked as reviewed')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Mark as reviewed: Title' })).toHaveCount(0);
	const states = () => api('GET', `/api/pages/${entry.id}/translations`);
	expect((await states()).bg.fields).toMatchObject({ title: 'ok', summary: 'review' });
	// what is typed is saved with it
	await field(page, 'Title').fill('За нас');
	await page.getByRole('button', { name: 'Mark all as reviewed' }).click();
	await expect(page.getByRole('button', { name: 'Mark all as reviewed' })).toHaveCount(0);
	expect((await states()).bg.fields).toMatchObject({ title: 'ok', summary: 'ok' });
	expect((await stored()).title.bg).toBe('За нас');

	await api('PATCH', `/api/pages/${entry.id}`, { summary: 'Who we became' });
	await page.reload();
	await page.getByRole('button', { name: /Bulgarian/ }).click();
	await page.getByRole('button', { name: 'Translate again: Summary' }).click();
	await expect(field(page, 'Summary')).toHaveValue('[bg] Who we became');
	expect((await stored()).title.bg).toBe('За нас');
});

test('broken JSON is not saved', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('Data') } });
	await page.goto(`/pages/${entry.id}`);
	await field(page, 'Data').fill('{ "open": ');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Some fields need fixing.')).toBeVisible();
	await expect(page.getByText('Not valid JSON.')).toBeVisible();
	await field(page, 'Data').fill('{ "open": true }');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect((await api('GET', `/api/pages/${entry.id}?draft=1`)).data).toEqual({ open: true });
});

test('someone else editing the entry locks it, until taken over', async ({ page, browser, api }) => {
	const { id } = await newPost(api);
	const editor = await createUser(api, 'editor');
	const other = await pageWithToken(browser, editor.token);
	await other.goto(`/posts/${id}`);
	await expect(field(other, 'Title')).toBeEditable();

	await page.goto(`/posts/${id}`);
	await expect(page.getByRole('alert').filter({ hasText: `${editor.email} is editing this entry.` })).toBeVisible();
	await expect(field(page, 'Title')).toBeDisabled();
	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(field(page, 'Title')).toBeEditable();
	await other.context().close();
});

test('after someone takes over, a save from the old page is refused and their change stays', async ({
	page,
	browser,
	api,
}) => {
	const { id } = await newPost(api);
	const editor = await createUser(api, 'editor');
	const old = await pageWithToken(browser, editor.token);
	await old.goto(`/posts/${id}`);
	await expect(field(old, 'Title')).toBeEditable();
	// the admin takes over and saves; the old page asks about the lock only every 30 seconds
	await page.goto(`/posts/${id}`);
	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(field(page, 'Title')).toBeEditable();
	const theirs = unique('Taken over');
	await field(page, 'Title').fill(theirs);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect.poll(async () => (await api('GET', `/api/posts/${id}?draft=1`)).title).toBe(theirs);
	// the old page still has the entry as it was: its save is refused, and what was typed stays in the form
	const mine = unique('Typed late');
	await field(old, 'Title').fill(mine);
	await old.getByRole('button', { name: 'Save draft' }).click();
	await expect(old.getByText(/changed since you opened it/).first()).toBeVisible();
	await expect(field(old, 'Title')).toHaveValue(mine);
	expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe(theirs);
	await old.context().close();
});
test('a role without update rights sees the entry read only', async ({ browser, api }) => {
	const { id } = await newPost(api);
	await api('POST', `/api/posts/${id}/publish`);
	const reader = await pageWithToken(browser, (await createUser(api, 'reviewer')).token);
	await reader.goto(`/posts/${id}`);
	await expect(reader.getByText('You can view this entry but not change it.')).toBeVisible();
	await expect(field(reader, 'Title')).toBeDisabled();
	await expect(reader.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
	await reader.context().close();
});

test.describe('the other kinds of field of a page', () => {
	// the offset of Sofia is two hours in winter, so a local time and its UTC differ
	test.use({ timezoneId: 'Europe/Sofia' });

	test('email, colour, date and time, files and related entries are saved and shown again', async ({ page, api }) => {
		const one = await newPost(api, { title: unique('Related one') });
		const two = await newPost(api, { title: unique('Related two') });
		const titles = await Promise.all(
			[one, two].map(async (p) => (await api('GET', `/api/posts/${p.id}?draft=1`)).title),
		);
		const stamp = Date.now().toString(36);
		const first = await upload(`first-${stamp}.png`, 'image/png', undefined, 'First');
		const second = await upload(`second-${stamp}.png`, 'image/png', undefined, 'Second');

		await page.goto('/pages/new');
		await field(page, 'Title').fill(unique('Page'));
		await field(page, 'Contact').fill('hello@example.com');
		await field(page, 'Accent').fill('#336699');
		await field(page, 'Opens at').fill('2026-12-20T10:30');

		await field(page, 'Gallery').click();
		const picker = page.getByRole('dialog');
		await picker.getByRole('button', { name: first.filename }).click();
		await picker.getByRole('button', { name: second.filename }).click();
		// a file uploaded in the panel is picked at once
		const third = `third-${stamp}.txt`;
		await picker
			.locator('input[type=file]')
			.setInputFiles({ name: third, mimeType: 'text/plain', buffer: Buffer.from('hello') });
		await expect(picker.getByRole('button', { name: third })).toHaveAttribute('aria-pressed', 'true');
		await picker.getByRole('button', { name: 'Done' }).click();
		await expect(page.getByText(first.filename, { exact: true })).toBeVisible();
		await expect(page.getByText(second.filename, { exact: true })).toBeVisible();
		await expect(page.getByText(third, { exact: true })).toBeVisible();

		await field(page, 'Related').click();
		for (const title of titles) await page.getByRole('option', { name: title, exact: true }).click();
		await page.keyboard.press('Escape');

		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(page).toHaveURL(/\/pages\/(?!new)[^/]+$/);
		const id = page.url().split('/').pop()!;
		const saved = await api('GET', `/api/pages/${id}?draft=1`);
		expect(saved).toMatchObject({ contact: 'hello@example.com', accent: '#336699' });
		expect(saved.opensAt).toBe('2026-12-20T08:30:00.000Z');
		expect(saved.gallery).toHaveLength(3);
		expect(saved.related.sort()).toEqual([one.id, two.id].sort());

		await page.reload();
		await expect(field(page, 'Contact')).toHaveValue('hello@example.com');
		await expect(field(page, 'Accent')).toHaveValue('#336699');
		await expect(field(page, 'Opens at')).toHaveValue('2026-12-20T10:30');
		await expect(page.getByText(first.filename, { exact: true })).toBeVisible();
		await expect(page.getByText(third, { exact: true })).toBeVisible();
		await expect(field(page, 'Related')).toContainText(titles[0]);
		await expect(field(page, 'Related')).toContainText(titles[1]);
	});
});

test('an embed field refuses a link that is not of a known provider', async ({ page, api }) => {
	await page.goto('/pages/new');
	await field(page, 'Title').fill(unique('Page'));
	await field(page, 'Video').fill('https://example.com/not-a-video');
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page.getByText('Must be a YouTube, Vimeo, Bluesky or Mastodon link')).toBeVisible();
	await expect(page).toHaveURL(/\/pages\/new$/);
});

// The site of the posts is at localhost:5173, where nothing listens: the browser gets a page that keeps the last message
// the admin sent it.
const stubSite = (page: Page) =>
	page.context().route('http://localhost:5173/**', (route) =>
		route.fulfill({
			contentType: 'text/html',
			body: '<!doctype html><title>site</title><script>addEventListener("message", (e) => { window.got = e.data; });</script>',
		}),
	);

test('Preview opens the page of the entry on the site with a token that reads only this draft', async ({
	page,
	api,
}) => {
	await stubSite(page);
	const slug = unique('mine').replace(' ', '-');
	const mine = await newPost(api, { slug });
	const other = await newPost(api);
	await page.goto(`/posts/${mine.id}`);
	const popupOpened = page.waitForEvent('popup');
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	const popup = await popupOpened;
	await popup.waitForURL(/localhost:5173\/blog\//);
	const url = new URL(popup.url());
	expect(url.pathname).toBe(`/blog/${slug}`);
	const token = url.searchParams.get('preview');
	expect(token).toBeTruthy();

	const read = (id: string) =>
		fetch(`${new URL(page.url()).origin}/api/posts/${id}?draft=1`, { headers: { authorization: `Bearer ${token}` } });
	expect((await read(mine.id)).status).toBe(200);
	expect((await read(other.id)).ok).toBe(false);
});

test('live preview shows the page beside the form and sends it each change', async ({ page, api }) => {
	await stubSite(page);
	const mine = await newPost(api, { slug: unique('live').replace(' ', '-') });
	await page.goto(`/posts/${mine.id}`);
	await page.getByRole('button', { name: 'Live preview' }).click();
	const title = unique('Typed');
	await field(page, 'Title').fill(title);
	await expect
		.poll(async () => page.frame({ url: /localhost:5173/ })?.evaluate(() => (window as any).got?.doc?.title))
		.toBe(title);
	const got = await page.frame({ url: /localhost:5173/ })!.evaluate(() => (window as any).got);
	expect(got).toMatchObject({ type: 'brace-cms:preview', collection: 'posts', id: mine.id });
	// pressing it again closes the page
	await page.getByRole('button', { name: 'Live preview' }).click();
	await expect(page.locator('iframe')).toHaveCount(0);
});

test.describe('files in rich text', () => {
	test('an image of the library is put in the text with its alt text, which can be changed', async ({ page, api }) => {
		const word = unique('view').split(' ')[1];
		// an image without alt text in the library can be picked here: the text asks for its own
		const picture = await upload(`${word}-bay.png`);
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		const body = page.getByRole('textbox', { name: 'Body' });
		await body.click();
		await body.pressSequentially('Before the picture.');
		const toolbar = page.getByRole('toolbar', { name: /Body/ });

		await toolbar.getByRole('button', { name: 'Image' }).click();
		const picker = page.getByRole('dialog', { name: 'Choose a file' });
		await picker.getByRole('searchbox').fill(word);
		await picker.getByRole('button', { name: picture.filename }).click();
		await expect(picker).toBeHidden();
		const asked = page.getByRole('alertdialog', { name: 'Image' });
		// without alt text nothing is put in
		await asked.getByRole('button', { name: 'Apply' }).click();
		await expect(toast(page, 'An image needs alt text')).toBeVisible();
		await expect(body.locator('img')).toHaveCount(0);

		await toolbar.getByRole('button', { name: 'Image' }).click();
		await picker.getByRole('searchbox').fill(word);
		await picker.getByRole('button', { name: picture.filename }).click();
		await asked.getByLabel('Alt text').fill('A quiet bay');
		await asked.getByRole('button', { name: 'Apply' }).click();
		const shown = body.getByRole('img', { name: 'A quiet bay' });
		await expect(shown).toBeVisible();
		// the picture takes a moment to load
		await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

		// with the image selected, the same tool changes its alt text
		await shown.click();
		await expect(toolbar.getByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true');
		await toolbar.getByRole('button', { name: 'Image' }).click();
		await expect(asked.getByLabel('Alt text')).toHaveValue('A quiet bay');
		await asked.getByLabel('Alt text').fill('A quiet bay at dawn');
		await asked.getByLabel('Alt text').press('Enter');
		await expect(body.getByRole('img', { name: 'A quiet bay at dawn' })).toBeVisible();

		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		const doc = await api('GET', `/api/posts/${id}?draft=1`);
		expect(doc.body.content).toContainEqual({
			type: 'image',
			attrs: { media: picture.id, src: picture.url, alt: 'A quiet bay at dawn', width: 40, height: 30 },
		});
		// the file is now in use
		await expect(api('DELETE', `/api/media/${picture.id}`)).rejects.toThrow(/409/);
		await page.reload();
		await expect(
			page.getByRole('textbox', { name: 'Body' }).getByRole('img', { name: 'A quiet bay at dawn' }),
		).toBeVisible();
	});

	test('a file of the library is linked from the words selected, or by its name', async ({ page, api }) => {
		const word = unique('terms').split(' ')[1];
		const file = await upload(`${word}-terms.txt`, 'text/plain', Buffer.from('terms'));
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		const body = page.getByRole('textbox', { name: 'Body' });
		const toolbar = page.getByRole('toolbar', { name: /Body/ });
		await body.click();
		await body.pressSequentially('Read the terms');
		await page.keyboard.press('Shift+Home');

		await toolbar.getByRole('button', { name: 'Link to a file' }).click();
		const picker = page.getByRole('dialog', { name: 'Choose a file' });
		await picker.getByRole('searchbox').fill(word);
		await picker.getByRole('button', { name: file.filename }).click();
		await expect(body.getByRole('link', { name: 'Read the terms' })).toHaveAttribute('href', file.url);

		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await toolbar.getByRole('button', { name: 'Link to a file' }).click();
		await picker.getByRole('searchbox').fill(word);
		await picker.getByRole('button', { name: file.filename }).click();
		await expect(body.getByRole('link', { name: file.filename })).toHaveAttribute('href', file.url);

		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		const doc = await api('GET', `/api/posts/${id}?draft=1`);
		expect(JSON.stringify(doc.body)).toContain(`"href":"${file.url}"`);
		await expect(api('DELETE', `/api/media/${file.id}`)).rejects.toThrow(/409/);
	});

	test('files dropped or pasted into the text are uploaded and put in', async ({ page, api }) => {
		const word = unique('drop').split(' ')[1];
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		const body = page.getByRole('textbox', { name: 'Body' });
		await body.click();
		await body.pressSequentially('Notes.');

		/** A drop or a paste of files on the editor, as a browser sends it. */
		const give = (how: 'drop' | 'paste', files: { name: string; type: string; bytes: number[] }[]) =>
			body.evaluate(
				(element, { how, files }) => {
					const data = new DataTransfer();
					for (const file of files)
						data.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
					const box = element.getBoundingClientRect();
					const at = { clientX: box.left + 20, clientY: box.top + 20, bubbles: true, cancelable: true };
					element.dispatchEvent(
						how === 'drop'
							? new DragEvent('drop', { ...at, dataTransfer: data })
							: new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
					);
				},
				{ how, files },
			);

		await give('drop', [
			{ name: `${word}-photo.png`, type: 'image/png', bytes: [...png()] },
			{ name: `${word}-notes.txt`, type: 'text/plain', bytes: [...Buffer.from('notes')] },
		]);
		const asked = page.getByRole('alertdialog', { name: 'Image' });
		await expect(asked.getByText(`${word}-photo.png`)).toBeVisible();
		await asked.getByLabel('Alt text').fill('A dropped photo');
		await asked.getByRole('button', { name: 'Apply' }).click();
		await expect(body.getByRole('img', { name: 'A dropped photo' })).toBeVisible();
		await expect(body.getByRole('link', { name: `${word}-notes.txt` })).toBeVisible();

		await give('paste', [{ name: `${word}-pasted.png`, type: 'image/png', bytes: [...png()] }]);
		await expect(asked.getByText(`${word}-pasted.png`)).toBeVisible();
		await asked.getByLabel('Alt text').fill('A pasted photo');
		await asked.getByRole('button', { name: 'Apply' }).click();
		await expect(body.getByRole('img', { name: 'A pasted photo' })).toBeVisible();

		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		const doc = await api('GET', `/api/posts/${id}?draft=1`);
		const images = doc.body.content.filter((node: { type: string }) => node.type === 'image');
		expect(images.map((node: { attrs: { alt: string } }) => node.attrs.alt).sort()).toEqual([
			'A dropped photo',
			'A pasted photo',
		]);
		// the three files are in the library, public
		const { docs } = await api('GET', `/api/media?q=${word}`);
		expect(docs.map((d: { filename: string; private: boolean }) => [d.filename, d.private]).sort()).toEqual([
			[`${word}-notes.txt`, false],
			[`${word}-pasted.png`, false],
			[`${word}-photo.png`, false],
		]);
	});
});

test('files dropped on a field of several files are uploaded and listed by name, size and type', async ({
	page,
	api,
}) => {
	const word = unique('attach').split(' ')[1];
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('Attachments') } });
	await page.goto(`/pages/${entry.id}`);
	const gallery = field(page, 'Gallery');
	await expect(page.getByText('or drop files here').first()).toBeVisible();

	/** A drop of files on the field, as a browser sends it. */
	const drop = (files: { name: string; type: string; bytes: number[] }[]) =>
		gallery.evaluate((element, files) => {
			const data = new DataTransfer();
			for (const file of files) data.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
			element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
		}, files);

	await drop([
		{ name: `${word}-manual.pdf`, type: 'application/pdf', bytes: [...Buffer.from('%PDF-1.4 manual')] },
		{ name: `${word}-prices.csv`, type: 'text/csv', bytes: [...Buffer.from('a,b')] },
		// an image has no alt text yet: it goes to the library, and waits there
		{ name: `${word}-photo.png`, type: 'image/png', bytes: [...png()] },
	]);
	const list = page.getByTestId('attachments');
	await expect(list.getByRole('listitem')).toHaveCount(2);
	await expect(list.getByRole('listitem').nth(0)).toContainText(`${word}-manual.pdf`);
	await expect(list.getByRole('listitem').nth(0)).toContainText(/15 bytes · application\/pdf/);
	await expect(list.getByRole('listitem').nth(1)).toContainText(/3 bytes · text\/csv/);
	await expect(toast(page, "Images without alt text can't be picked. Add it in the media library.")).toBeVisible();

	await page.getByRole('button', { name: `Remove: ${word}-prices.csv` }).click();
	await expect(list.getByRole('listitem')).toHaveCount(1);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	const saved = await api('GET', `/api/pages/${entry.id}?draft=1&depth=1`);
	expect(saved.gallery.map((file: { filename: string }) => file.filename)).toEqual([`${word}-manual.pdf`]);
	const { docs } = await api('GET', `/api/media?q=${word}`);
	expect(docs).toHaveLength(3);
});

test('a version that can not be read again shows no difference and nothing to restore', async ({ page, api }) => {
	const { id } = await newPost(api, { title: 'First title' });
	await api('PATCH', `/api/posts/${id}`, { title: 'Second title' });
	await page.goto(`/posts/${id}`);
	await page.getByRole('button', { name: 'History' }).click();
	const panel = page.getByRole('dialog');
	await panel.locator('ol button').last().click();
	await expect(panel.getByRole('button', { name: /Restore/ })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(panel).toBeHidden();

	// an autosave is written over under the same number: what was read before may not be what is there
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	await page.route(/\/versions\?v=/, async (route) => {
		await held;
		await route.fulfill({ status: 500, body: '{}' });
	});
	await page.getByRole('button', { name: 'History' }).click();
	await panel.locator('ol button').last().click();
	await expect(panel.getByText(/^Loading/)).toBeVisible();
	await expect(panel.getByRole('button', { name: /Restore/ })).toHaveCount(0);
	answer();
	await expect(panel.getByText('load the files')).toBeVisible();
	await expect(panel.getByRole('button', { name: /Restore/ })).toHaveCount(0);
	await expect(panel.getByText('First title')).toHaveCount(0);
});
