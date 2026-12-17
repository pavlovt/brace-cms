// Editing without losing work: a read-only entry has no editable rich text, a failed request keeps the
// form, the autosave says what is wrong and tries again, and a locked entry is read only from the first paint.
import { adminState, baseURL, createUser, expect, field, pageWithToken, test, toast, unique } from './fixtures.ts';

const newPost = (api: <T = any>(method: string, path: string, body?: unknown) => Promise<T>) =>
	api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });

test('the rich text editor is read only when the entry is', async ({ browser, api }) => {
	const { id } = await newPost(api);
	await api('POST', `/api/posts/${id}/publish`);
	const reader = await pageWithToken(browser, (await createUser(api, 'reviewer')).token);
	await reader.goto(`/posts/${id}`);
	await expect(field(reader, 'Title')).toBeDisabled();
	await expect(reader.getByRole('textbox', { name: 'Body' })).toHaveAttribute('contenteditable', 'false');
	await reader.context().close();
});

test('the rich text editor of a locked entry is read only until taken over', async ({ page, browser, api }) => {
	const { id } = await newPost(api);
	const other = await pageWithToken(browser, (await createUser(api, 'editor')).token);
	await other.goto(`/posts/${id}`);
	await expect(other.getByRole('textbox', { name: 'Body' })).toHaveAttribute('contenteditable', 'true');

	await page.goto(`/posts/${id}`);
	await expect(page.getByRole('button', { name: 'Take over' })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Body' })).toHaveAttribute('contenteditable', 'false');
	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(page.getByRole('textbox', { name: 'Body' })).toHaveAttribute('contenteditable', 'true');
	await other.context().close();
});

test('a locked entry is read only in the page as the server sent it', async ({ browser, api }) => {
	const { id } = await newPost(api);
	const editor = await createUser(api, 'editor');
	const other = await pageWithToken(browser, editor.token);
	await other.goto(`/posts/${id}`);
	await expect(field(other, 'Title')).toBeEditable();

	// no script runs, so the lock cannot have been looked up in the browser
	const context = await browser.newContext({ baseURL, javaScriptEnabled: false, storageState: adminState });
	const page = await context.newPage();
	await page.goto(`/posts/${id}`);
	await expect(page.getByRole('alert').filter({ hasText: `${editor.email} is editing this entry.` })).toBeVisible();
	await expect(field(page, 'Title')).toBeDisabled();
	await context.close();
	await other.context().close();
});

test('a save that fails keeps the form and says so', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await field(page, 'Title').fill('Typed, not stored');
	await page.route(/\?\/save/, (route) =>
		route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { message: 'Internal Error' } }) }),
	);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'The request failed. Your changes are still here; try again.')).toBeVisible();
	await expect(field(page, 'Title')).toHaveValue('Typed, not stored');
	await expect(page).toHaveURL(new RegExp(`/posts/${id}$`));
	await expect(page.getByRole('button', { name: 'Save draft' })).toBeEnabled();

	// the same form saves once the server answers
	await page.unroute(/\?\/save/);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe('Typed, not stored');
});

test('a failed publish keeps the form too', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await field(page, 'Title').fill('Typed before publishing');
	await page.route(/\?\/publish/, (route) => route.abort('failed'));
	await page.getByRole('button', { name: 'Publish' }).click();
	await expect(toast(page, 'The request failed. Your changes are still here; try again.')).toBeVisible();
	await expect(field(page, 'Title')).toHaveValue('Typed before publishing');
});

test('the autosave shows what is wrong with a field', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await field(page, 'Reading time (min)').fill('-3');
	await expect(page.getByText('Not saved yet: some fields need fixing.')).toBeVisible({ timeout: 10_000 });
	await expect(field(page, 'Reading time (min)')).toHaveAttribute('aria-invalid', 'true');
	// fixing it saves, and the mark goes
	await field(page, 'Reading time (min)').fill('4');
	await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 });
	await expect(field(page, 'Reading time (min)')).not.toHaveAttribute('aria-invalid', 'true');
});

test('a failed autosave is tried again when the browser is back online or in focus', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await page.route(/\/autosave$/, (route) => route.abort('failed'));
	await field(page, 'Title').fill('Typed while offline');
	await expect(page.getByText("Couldn't save the draft.")).toBeVisible({ timeout: 10_000 });

	await page.unroute(/\/autosave$/);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 });
	expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe('Typed while offline');

	await page.route(/\/autosave$/, (route) => route.abort('failed'));
	await field(page, 'Title').fill('Typed again');
	await expect(page.getByText("Couldn't save the draft.")).toBeVisible({ timeout: 10_000 });
	await page.unroute(/\/autosave$/);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 });
	expect((await api('GET', `/api/posts/${id}?draft=1`)).title).toBe('Typed again');
});

test('switching the language keeps JSON that is not valid yet, with its error', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('Data') } });
	await page.goto(`/pages/${entry.id}`);
	await field(page, 'Data').fill('{ "open": ');
	await page.getByRole('button', { name: /Bulgarian/ }).click();
	await page.getByRole('button', { name: /English/ }).click();
	await expect(field(page, 'Data')).toHaveValue('{ "open": ');
	await expect(page.getByText('Not valid JSON.')).toBeVisible();
	// and it still stops a save
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Some fields need fixing.')).toBeVisible();
	await field(page, 'Data').fill('{ "open": true }');
	await expect(page.getByText('Not valid JSON.')).toHaveCount(0);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	expect((await api('GET', `/api/pages/${entry.id}?draft=1`)).data).toEqual({ open: true });
});
