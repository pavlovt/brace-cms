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
		route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ type: 'error', error: { message: 'Internal Error' } }),
		}),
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

test('JSON that is not valid in another language stops the autosave, leaving and the save', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('Notes') } });
	await page.goto(`/pages/${entry.id}`);
	let autosaves = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && /\/autosave$/.test(request.url())) autosaves++;
	});
	await field(page, 'Notes').fill('{ "open": ');
	await page.getByRole('button', { name: /Bulgarian/ }).click();
	await expect(field(page, 'Notes')).toHaveValue('');
	// the language with the problem says so
	await expect(page.getByRole('button', { name: /English/ }).getByRole('img', { name: 'Has errors' })).toBeVisible();

	// a change here is not stored with the other language's last valid text
	await field(page, 'Title').fill('Заглавие');
	await page.waitForTimeout(3000);
	expect(autosaves).toBe(0);

	// leaving asks
	await page.getByRole('link', { name: 'Back to Pages' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Unsaved changes' });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Keep editing' }).click();
	await expect(dialog).toBeHidden();
	await expect(page).toHaveURL(new RegExp(`/pages/${entry.id}$`));

	// and a save goes to the field
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Some fields need fixing.')).toBeVisible();
	await expect(field(page, 'Notes')).toBeFocused();
	await expect(field(page, 'Notes')).toHaveValue('{ "open": ');
	expect((await api('GET', `/api/pages/${entry.id}?draft=1&locale=all`)).title.bg).toBeFalsy();

	await field(page, 'Notes').fill('{ "open": true }');
	await expect(page.getByRole('img', { name: 'Has errors' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
	const doc = await api('GET', `/api/pages/${entry.id}?draft=1&locale=all`);
	expect(doc.notes.en).toEqual({ open: true });
	expect(doc.title.bg).toBe('Заглавие');
});

test('JSON in a row that was removed is forgotten, in the row that takes its place too', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('Rows') } });
	await page.goto(`/pages/${entry.id}`);
	const rows = page.getByRole('group', { name: 'Rows' });
	await rows.getByRole('button', { name: 'Add a row' }).click();
	await field(rows, 'Payload').fill('{ bad');
	await expect(page.getByText('Not valid JSON.')).toBeVisible();
	await rows.getByRole('button', { name: 'Remove row 1' }).click();
	await page.getByRole('button', { name: /Bulgarian/ }).click();
	await page.getByRole('button', { name: /English/ }).click();
	await rows.getByRole('button', { name: 'Add a row' }).click();
	await expect(field(rows, 'Payload')).toHaveValue('');
	await expect(page.getByText('Not valid JSON.')).toHaveCount(0);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();
});

test('a save after the session ended keeps the form and says so', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await field(page, 'Title').fill('Typed after the session ended');
	await page.context().clearCookies();
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(page.getByRole('alert').filter({ hasText: 'Your session has ended.' })).toBeVisible();
	await expect(field(page, 'Title')).toHaveValue('Typed after the session ended');
	await expect(page).toHaveURL(new RegExp(`/posts/${id}$`));
	await expect(page.getByRole('button', { name: 'Save draft' })).toBeEnabled();
	// it is not stored, so leaving asks
	await page.getByRole('link', { name: 'Back to Posts' }).click();
	await expect(page.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeVisible();
});

test('an autosave after the session ended says so, and is not tried again', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await page.context().clearCookies();
	let autosaves = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && /\/autosave$/.test(request.url())) autosaves++;
	});
	await field(page, 'Title').fill('Typed after the session ended');
	await expect(page.getByRole('alert').filter({ hasText: 'Your session has ended.' })).toBeVisible({ timeout: 10_000 });
	await expect(field(page, 'Title')).toHaveValue('Typed after the session ended');
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await page.waitForTimeout(1000);
	expect(autosaves).toBe(1);
});

test('a manual save ends the wait to send a failed autosave again', async ({ page, api }) => {
	const { id } = await newPost(api);
	await page.goto(`/posts/${id}`);
	await page.route(/\/autosave$/, (route) => route.abort('failed'));
	await field(page, 'Title').fill('Typed while offline');
	await expect(page.getByText("Couldn't save the draft.")).toBeVisible({ timeout: 10_000 });
	await page.unroute(/\/autosave$/);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect(toast(page, 'Saved')).toBeVisible();

	let autosaves = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && /\/autosave$/.test(request.url())) autosaves++;
	});
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await page.waitForTimeout(1000);
	expect(autosaves).toBe(0);
});

test('a failed autosave is not sent again for another entry', async ({ page, api }) => {
	const author = await api('POST', '/api/authors', { name: unique('Author') });
	const title = unique('Cites');
	const post = await api('POST', '/api/posts', { title, author: author.id });
	await page.goto(`/authors/${author.id}`);
	await page.route(/\/autosave$/, (route) => route.abort('failed'));
	await field(page, 'Name').fill('Typed offline');
	await expect(page.getByText("Couldn't save the draft.")).toBeVisible({ timeout: 10_000 });
	await page.unroute(/\/autosave$/);

	// the same page, now for a post
	await page.getByRole('link', { name: title }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Leave without saving' }).click();
	await expect(page).toHaveURL(new RegExp(`/posts/${post.id}$`));
	await expect(field(page, 'Title')).toHaveValue(title);
	let autosaves = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && /\/autosave$/.test(request.url())) autosaves++;
	});
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await page.waitForTimeout(1000);
	expect(autosaves).toBe(0);
});

test('moving the stage waits for the autosave on its way', async ({ page, api }) => {
	const entry = await api('POST', '/api/pages?locale=all', { title: { en: unique('Staged') } });
	await page.goto(`/pages/${entry.id}`);
	let autosaves = 0;
	await page.route(/\/autosave$/, async (route) => {
		autosaves++;
		await new Promise((resolve) => setTimeout(resolve, 1500));
		await route.continue();
	});
	await field(page, 'Title').fill('Typed before moving');
	await expect.poll(() => autosaves, { timeout: 10_000 }).toBe(1);
	await page.getByLabel('Move to stage').selectOption('review');
	await page.getByRole('button', { name: 'Move', exact: true }).click();
	await expect(toast(page, 'Moved')).toBeVisible();
	await expect(
		toast(page, 'This entry changed since you opened it. Copy what you need, then reload the page.'),
	).toHaveCount(0);
	const doc = await api('GET', `/api/pages/${entry.id}?draft=1&locale=all`);
	expect(doc.stage).toBe('review');
	expect(doc.title.en).toBe('Typed before moving');
});

test('the lock found while the page is open makes the rich text read only, and taking over keeps what was typed', async ({
	page,
	browser,
	api,
}) => {
	const { id } = await newPost(api);
	await page.clock.install();
	await page.goto(`/posts/${id}`);
	await expect(page.getByRole('textbox', { name: 'Body' })).toHaveAttribute('contenteditable', 'true');
	// typed, and not stored: the autosave fails
	await page.route(/\/autosave$/, (route) => route.abort('failed'));
	await field(page, 'Title').fill('Typed before the lock');

	const editor = await createUser(api, 'editor');
	const other = await pageWithToken(browser, editor.token);
	await other.goto(`/posts/${id}`);
	await other.getByRole('button', { name: 'Take over' }).click();
	await expect(field(other, 'Title')).toBeEditable();

	// the page asks again every 30 seconds
	await page.clock.runFor(31_000);
	await expect(page.getByRole('alert').filter({ hasText: `${editor.email} is editing this entry.` })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Body' })).toHaveAttribute('contenteditable', 'false');
	await expect(field(page, 'Title')).toBeDisabled();

	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(field(page, 'Title')).toBeEditable();
	await expect(field(page, 'Title')).toHaveValue('Typed before the lock');
	await other.context().close();
});

test('the rows of a locked entry cannot be dragged', async ({ page, browser, api }) => {
	const { id } = await newPost(api);
	await api('PATCH', `/api/posts/${id}`, { credits: [{ role: 'First' }, { role: 'Second' }] });
	await page.goto(`/posts/${id}`);
	const roles = (scope: typeof page) => scope.getByRole('group', { name: 'Credits' }).getByLabel('Role');
	await expect(roles(page)).toHaveCount(2);

	// a locked page, in the browser of someone else: the rows show, and stay as they are
	const other = await pageWithToken(browser, (await createUser(api, 'editor')).token);
	await other.goto(`/posts/${id}`);
	await expect(other.getByRole('button', { name: 'Take over' })).toBeVisible();
	await expect(roles(other)).toHaveCount(2);
	const grips = other.locator('span.cursor-grab');
	await grips.first().dragTo(grips.last());
	await expect(roles(other).first()).toHaveValue('First');
	await expect(roles(other).last()).toHaveValue('Second');

	// the same drag moves them for the one who has the entry
	await page.locator('span.cursor-grab').first().dragTo(page.locator('span.cursor-grab').last());
	await expect(roles(page).first()).toHaveValue('Second');
	await other.context().close();
});
