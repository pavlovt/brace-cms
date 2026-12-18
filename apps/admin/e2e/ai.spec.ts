// The AI help in the admin, with the fake model of e2e/inbox.mjs (the config's `ai` points at it): a suggestion for the
// SEO group and its undo, a draft of a new entry, alt text, what happens when the help is refused or over its limit,
// and the Configuration tab and the Users page that set the limits. Every answer is a suggestion in the form: the
// tests check it is never counted as saved.
import {
	type Api,
	aiRequests,
	createUser,
	expect,
	field,
	pageWithToken,
	test,
	toast,
	unique,
	upload,
} from './fixtures.ts';

const mailPort = process.env.E2E_MAIL_PORT ?? '4526';

const newPost = (api: Api, title = unique('AI post')) => api<{ id: string }>('POST', '/api/posts', { title });
const seoGroup = (page: import('@playwright/test').Page) => page.getByRole('group', { name: 'SEO' });
const fileName = (prefix: string) => `${unique(prefix).replace(' ', '-')}.png`;

/** The id of a user, by email. */
const userId = async (api: Api, email: string) =>
	(await api<{ users: { id: string; email: string }[] }>('GET', '/api/users')).users.find((u) => u.email === email)!.id;

test.describe('Suggest SEO', () => {
	test('fills the title and description of the SEO group, and Undo puts the earlier text back', async ({
		page,
		api,
	}) => {
		const title = unique('Sourdough');
		const post = await api<{ id: string }>('POST', '/api/posts', { title, seo: { title: 'Earlier title' } });
		await page.goto(`/posts/${post.id}`);
		const seo = seoGroup(page);
		await seo.getByRole('button', { name: 'Suggest with AI' }).click();

		await expect(seo.getByLabel('Title')).toHaveValue('AI suggested title');
		await expect(seo.getByLabel('Description')).toHaveValue('AI suggested description');
		const done = page.locator('[data-sonner-toast]').filter({ hasText: 'Suggested by AI: Title, Description.' });
		await expect(done).toBeVisible();
		// the model was asked from the form, with no key
		const asked = (await aiRequests()).find((call) => call.schema === 'seo' && call.user.includes(title));
		expect(asked).toBeTruthy();
		expect(asked!.authorization).toBeNull();

		await done.getByRole('button', { name: 'Undo' }).click();
		await expect(seo.getByLabel('Title')).toHaveValue('Earlier title');
		await expect(seo.getByLabel('Description')).toHaveValue('');
	});

	test('sends the form as it is now, and what it fills is not counted as saved', async ({ page, api }) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		// no autosave gets through, so only the page's own knowledge of what is stored can tell
		await page.route(/\/autosave$/, (route) => route.abort('failed'));
		const typed = unique('Typed and not saved');
		await field(page, 'Title').fill(typed);
		await seoGroup(page).getByRole('button', { name: 'Suggest with AI' }).click();
		await expect(seoGroup(page).getByLabel('Title')).toHaveValue('AI suggested title');
		expect((await aiRequests()).some((call) => call.schema === 'seo' && call.user.includes(typed))).toBe(true);

		await page.getByRole('link', { name: /^Back to/ }).click();
		const asking = page.getByRole('alertdialog', { name: 'Unsaved changes' });
		await expect(asking).toBeVisible();
		await asking.getByRole('button', { name: 'Keep editing' }).click();

		// saved the usual way, the suggestion is in the entry
		await page.unroute(/\/autosave$/);
		await expect(asking).toBeHidden();
		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		expect(await api('GET', `/api/posts/${id}?draft=1`)).toMatchObject({ seo: { title: 'AI suggested title' } });
	});

	test('a suggestion with nothing changed in the form leaves the page asking before it is left', async ({
		page,
		api,
	}) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		await page.route(/\/autosave$/, (route) => route.abort('failed'));
		await seoGroup(page).getByRole('button', { name: 'Suggest with AI' }).click();
		await expect(seoGroup(page).getByLabel('Description')).toHaveValue('AI suggested description');
		await page.getByRole('link', { name: /^Back to/ }).click();
		await expect(page.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeVisible();
	});

	test('a call that is still waiting does not stop a save', async ({ page, api }) => {
		const { id } = await newPost(api, unique('Slow answer [slow]'));
		await page.goto(`/posts/${id}`);
		await seoGroup(page).getByRole('button', { name: 'Suggest with AI' }).click();
		await expect(seoGroup(page).getByRole('button', { name: 'Suggesting…' })).toBeDisabled();
		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		// the form was made again by the save: the late answer has nowhere to go, and breaks nothing
		await page.waitForTimeout(2000);
		await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Suggested by AI' })).toHaveCount(0);
		await expect(field(page, 'Title')).toBeEditable();
	});

	test('says what went wrong for a provider that is busy or answers badly', async ({ page, api }) => {
		const busy = await newPost(api, unique('Busy [busy]'));
		await page.goto(`/posts/${busy.id}`);
		await seoGroup(page).getByRole('button', { name: 'Suggest with AI' }).click();
		await expect(toast(page, 'The AI provider is busy. Try again in a moment.')).toBeVisible();
		await expect(seoGroup(page).getByLabel('Title')).toHaveValue('');

		const broken = await newPost(api, unique('Broken [broken]'));
		await page.goto(`/posts/${broken.id}`);
		await seoGroup(page).getByRole('button', { name: 'Suggest with AI' }).click();
		await expect(toast(page, 'The AI’s answer couldn’t be used. Try again.')).toBeVisible();
	});

	test('a collection without an SEO group has no button', async ({ page, api }) => {
		const author = await api<{ id: string }>('POST', '/api/authors', { name: unique('Author') });
		await page.goto(`/authors/${author.id}`);
		await expect(field(page, 'Name')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Suggest with AI' })).toHaveCount(0);
	});
});

test.describe('Draft with AI', () => {
	test('fills only the empty fields of a new entry, lists what it could not fill, and Undo empties them', async ({
		page,
	}) => {
		await page.goto('/posts/new');
		const mine = unique('My own title');
		await field(page, 'Title').fill(mine);
		const open = page.getByRole('button', { name: 'Draft with AI' });
		await open.click();
		const sheet = page.getByRole('dialog', { name: 'Draft with AI' });
		await expect(sheet.getByText('0 of 2000 characters')).toBeVisible();
		await sheet.getByLabel('What should the entry be about?').fill('A post about sourdough [invalid number]');
		await sheet.getByRole('button', { name: 'Generate' }).click();

		const result = sheet.getByRole('status');
		await expect(result).toContainText('Filled in:');
		// what the editor wrote is not asked for, and a value that fails its field is left out and named
		await expect(result).not.toContainText('Title');
		await expect(result).toContainText('Couldn’t fill: Reading time (min)');
		// the prompt went with the question, and the title the editor wrote was not asked for
		const asked = (await aiRequests()).find(
			(call) => call.schema === 'draft' && call.user.includes('A post about sourdough'),
		);
		expect(asked!.fields).toContain('body');
		expect(asked!.fields).not.toContain('title');
		await page.keyboard.press('Escape');
		await expect(sheet).toHaveCount(0);
		// the focus is back on the button that opened it
		await expect(open).toBeFocused();

		await expect(field(page, 'Title')).toHaveValue(mine);
		await expect(field(page, 'Reading time (min)')).toHaveValue('');
		await expect(page.getByRole('checkbox', { name: 'Featured' })).toBeChecked();
		await expect(page.getByRole('combobox', { name: 'Category' })).toContainText('News');
		await expect(field(page, 'Published on')).toHaveValue('2026-01-15');
		await expect(page.getByText('AI topics one', { exact: true })).toBeVisible();
		await expect(page.getByRole('textbox', { name: 'Body' })).toContainText('AI body one');

		// a draft is not saved, and leaving asks
		await page.getByRole('link', { name: /^Back to/ }).click();
		const asking = page.getByRole('alertdialog', { name: 'Unsaved changes' });
		await expect(asking).toBeVisible();
		await asking.getByRole('button', { name: 'Keep editing' }).click();

		await open.click();
		await sheet.getByRole('button', { name: 'Undo' }).click();
		await expect(sheet.getByRole('button', { name: 'Undone' })).toBeDisabled();
		await page.keyboard.press('Escape');
		await expect(field(page, 'Title')).toHaveValue(mine);
		await expect(page.getByRole('checkbox', { name: 'Featured' })).not.toBeChecked();
		await expect(page.getByRole('textbox', { name: 'Body' })).not.toContainText('AI body one');
		await expect(page.getByText('AI topics one', { exact: true })).toHaveCount(0);
	});

	test('a checkbox that was set to false counts as written', async ({ page }) => {
		await page.goto('/posts/new');
		const featured = page.getByRole('checkbox', { name: 'Featured' });
		await featured.check();
		await featured.uncheck();
		await page.getByRole('button', { name: 'Draft with AI' }).click();
		const sheet = page.getByRole('dialog', { name: 'Draft with AI' });
		await sheet.getByLabel('What should the entry be about?').fill('Keep the checkbox');
		await sheet.getByRole('button', { name: 'Generate' }).click();
		await expect(sheet.getByRole('status')).toContainText('Filled in:');
		await expect(sheet.getByRole('status')).not.toContainText('Featured');
		await page.keyboard.press('Escape');
		await expect(featured).not.toBeChecked();
	});

	test('says why a request was refused, and keeps the prompt', async ({ page }) => {
		await page.goto('/posts/new');
		await page.getByRole('button', { name: 'Draft with AI' }).click();
		const sheet = page.getByRole('dialog', { name: 'Draft with AI' });
		// nothing to send
		await expect(sheet.getByRole('button', { name: 'Generate' })).toBeDisabled();
		await sheet.getByLabel('What should the entry be about?').fill('A post [busy]');
		await sheet.getByRole('button', { name: 'Generate' }).click();
		await expect(sheet.getByRole('alert')).toHaveText('The AI provider is busy. Try again in a moment.');
		await expect(sheet.getByLabel('What should the entry be about?')).toHaveValue('A post [busy]');
	});

	test('an existing entry has no draft panel', async ({ page, api }) => {
		const { id } = await newPost(api);
		await page.goto(`/posts/${id}`);
		await expect(field(page, 'Title')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Draft with AI' })).toHaveCount(0);
	});

	test('a localized collection is drafted in the language being edited', async ({ page }) => {
		await page.goto('/pages/new');
		await page.getByRole('button', { name: 'Bulgarian' }).click();
		await page.getByRole('button', { name: 'Draft with AI' }).click();
		const sheet = page.getByRole('dialog', { name: 'Draft with AI' });
		const prompt = unique('Page in Bulgarian');
		await sheet.getByLabel('What should the entry be about?').fill(prompt);
		await sheet.getByRole('button', { name: 'Generate' }).click();
		await expect(sheet.getByRole('status')).toContainText('Filled in:');
		await page.keyboard.press('Escape');
		// the Bulgarian title is filled, the English one is not
		await expect(field(page, 'Title')).toHaveValue('AI title');
		const asked = (await aiRequests()).find((call) => call.schema === 'draft' && call.user.includes(prompt));
		expect(asked!.system).toContain('"bg"');
		await page.getByRole('button', { name: 'English' }).click();
		await expect(field(page, 'Title')).toHaveValue('');
	});
});

test.describe('alt text', () => {
	test('is suggested in the language chosen, put in the field and saved only with Save', async ({ page, api }) => {
		const file = await upload(fileName('harbour'));
		await page.goto('/media');
		await page.getByRole('button', { name: file.filename }).click();
		const details = page.getByRole('dialog', { name: file.filename });

		await details.getByRole('button', { name: 'Suggest alt text' }).click();
		await expect(details.getByLabel('Alt text', { exact: true })).toHaveValue('A red square from the fake AI (en)');
		await expect(toast(page, 'Alt text suggested. Check it, then save.')).toBeVisible();
		// a picture was sent, nothing was saved
		expect((await aiRequests()).some((call) => call.schema === 'alt' && call.image)).toBe(true);
		expect((await api<{ alt: string | null }>('GET', `/api/media/${file.id}`)).alt).toBeFalsy();

		await details.getByRole('combobox', { name: 'Language of the suggestion' }).selectOption('bg');
		await details.getByRole('button', { name: 'Suggest alt text' }).click();
		await expect(details.getByLabel('Alt text', { exact: true })).toHaveValue('A red square from the fake AI (bg)');

		await details.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		expect(await api('GET', `/api/media/${file.id}`)).toMatchObject({ alt: 'A red square from the fake AI (bg)' });
	});

	test('the details ask before they are closed with a suggestion that is not saved', async ({ page }) => {
		const file = await upload(fileName('pier'));
		await page.goto('/media');
		await page.getByRole('button', { name: file.filename }).click();
		const details = page.getByRole('dialog', { name: file.filename });
		await details.getByRole('button', { name: 'Suggest alt text' }).click();
		await expect(details.getByLabel('Alt text', { exact: true })).toHaveValue(/^A red square/);
		await page.keyboard.press('Escape');
		await expect(page.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeVisible();
	});

	test('a document image has no suggest button', async ({ page }) => {
		const svg = Buffer.from(
			'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
		);
		const file = await upload(`${unique('logo').replace(' ', '-')}.svg`, 'image/svg+xml', svg);
		await page.goto('/media');
		await page.getByRole('button', { name: file.filename }).click();
		const details = page.getByRole('dialog', { name: file.filename });
		await expect(details.getByLabel('Alt text', { exact: true })).toBeVisible();
		await expect(details.getByRole('button', { name: 'Suggest alt text' })).toHaveCount(0);
	});
});

test.describe('who may use it', () => {
	test('a role that is not in ai.roles sees no AI buttons', async ({ browser, api }) => {
		const author = await createUser(api, 'author');
		const page = await pageWithToken(browser, author.token);
		await page.goto('/posts/new');
		await expect(field(page, 'Title')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Draft with AI' })).toHaveCount(0);
		await page.getByLabel('Title').first().fill('Mine');
		await expect(seoGroup(page).getByRole('button', { name: 'Suggest with AI' })).toHaveCount(0);
		// the API refuses it as well
		const answer = await page.request.post('/api/posts/ai/draft', {
			headers: { authorization: `Bearer ${author.token}` },
			data: { prompt: 'A post' },
		});
		expect(answer.status()).toBe(403);
		await page.context().close();
	});

	test('a user the AI is turned off for sees no AI buttons', async ({ browser, api }) => {
		const editor = await createUser(api, 'editor');
		await api('PUT', `/api/users/${await userId(api, editor.email)}/ai`, { off: true });
		const page = await pageWithToken(browser, editor.token);
		await page.goto('/posts/new');
		await expect(field(page, 'Title')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Draft with AI' })).toHaveCount(0);
		await expect(seoGroup(page).getByRole('button', { name: 'Suggest with AI' })).toHaveCount(0);
		await page.context().close();
	});

	test('turning it off while a page is open shows the refusal', async ({ browser, api }) => {
		const editor = await createUser(api, 'editor');
		const { id } = await newPost(api);
		const page = await pageWithToken(browser, editor.token);
		await page.goto(`/posts/${id}`);
		await expect(seoGroup(page).getByRole('button', { name: 'Suggest with AI' })).toBeVisible();
		await api('PUT', `/api/users/${await userId(api, editor.email)}/ai`, { off: true });
		await seoGroup(page).getByRole('button', { name: 'Suggest with AI' }).click();
		await expect(toast(page, 'AI help is turned off for your account.')).toBeVisible();
		await page.context().close();
	});

	test('a limit that is used up is shown with the time to wait', async ({ browser, api }) => {
		const editor = await createUser(api, 'editor');
		await api('PUT', `/api/users/${await userId(api, editor.email)}/ai`, { perMinute: 1 });
		const { id } = await newPost(api);
		const page = await pageWithToken(browser, editor.token);
		await page.goto(`/posts/${id}`);
		const suggest = seoGroup(page).getByRole('button', { name: 'Suggest with AI' });
		await suggest.click();
		await expect(seoGroup(page).getByLabel('Title')).toHaveValue('AI suggested title');
		await expect(suggest).toBeEnabled();
		await suggest.click();
		await expect(
			page
				.locator('[data-sonner-toast]')
				.filter({ hasText: /You have used your AI requests for this minute\. Try again in \d+ seconds?\./ }),
		).toBeVisible();
		await page.context().close();
	});
});

test.describe('the AI tab of the Configuration', () => {
	test('shows the config without a key, and sets the default limits within their bounds', async ({ page, api }) => {
		await page.goto('/configuration');
		await page.getByRole('main').last().getByRole('link', { name: 'AI', exact: true }).click();
		await expect(page).toHaveURL(/\/configuration\/ai$/);

		const main = page.getByRole('main').last();
		await expect(main.getByText('openai-compatible', { exact: true })).toBeVisible();
		await expect(main.getByText('fake', { exact: true })).toBeVisible();
		// the host only, and no key to show
		await expect(main.getByText(`127.0.0.1:${mailPort}`, { exact: true })).toBeVisible();
		await expect(main.getByText('No key is used')).toBeVisible();
		await expect(main).not.toContainText('/ai');
		const config = await api<{ ai: { keySet: boolean | null; apiKeyEnv: string | null } }>('GET', '/api/configuration');
		expect(config.ai).toMatchObject({ keySet: null, apiKeyEnv: null });

		const table = main.getByRole('table');
		const perMinute = table.getByRole('row').filter({ hasText: 'Per minute' });
		await expect(perMinute.getByRole('cell').nth(1)).toHaveText('1000');

		// out of its range
		await main.getByLabel('Per minute').fill('0');
		await main.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(toast(page, 'Each limit must be a whole number within the range shown.')).toBeVisible();
		await expect(main.getByLabel('Per minute')).toHaveAttribute('aria-invalid', 'true');

		await main.getByLabel('Per minute').fill('500');
		await main.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(toast(page, 'Default limits saved. The change is in the audit log.')).toBeVisible();
		await expect(perMinute.getByRole('cell').nth(2)).toHaveText('500');
		await expect(perMinute.getByRole('cell').nth(3)).toHaveText('500');
		expect((await api<{ ai: { limits: { stored: object } } }>('GET', '/api/configuration')).ai.limits.stored).toEqual({
			perMinute: 500,
		});

		await main.getByRole('button', { name: 'Use the config’s values' }).click();
		await expect(
			toast(page, 'Default limits are back to the config’s values. The change is in the audit log.'),
		).toBeVisible();
		await expect(perMinute.getByRole('cell').nth(2)).toHaveText('–');
		await expect(perMinute.getByRole('cell').nth(3)).toHaveText('1000');
	});

	test('a session that ended sends the save to the login page', async ({ browser, api }) => {
		const admin = await createUser(api, 'admin');
		const page = await pageWithToken(browser, admin.token);
		await page.goto('/configuration/ai');
		const main = page.getByRole('main').last();
		await main.getByLabel('Per minute').fill('500');
		await page.context().request.post('/api/auth/logout', { headers: { authorization: `Bearer ${admin.token}` } });
		await main.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(page).toHaveURL(/\/login/);
		await page.context().close();
	});

	test('a role that lost the right is told the limits could not be saved', async ({ browser, api }) => {
		const admin = await createUser(api, 'admin');
		const page = await pageWithToken(browser, admin.token);
		await page.goto('/configuration/ai');
		const main = page.getByRole('main').last();
		await main.getByLabel('Per minute').fill('500');
		await api('PATCH', `/api/users/${await userId(api, admin.email)}`, { role: 'editor' });
		await main.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(toast(page, 'The limits could not be saved.')).toBeVisible();
		await page.context().close();
	});

	test('is not there for a role that is not an admin', async ({ browser, api }) => {
		const editor = await createUser(api, 'editor');
		const page = await pageWithToken(browser, editor.token);
		const response = await page.goto('/configuration/ai');
		expect(response?.status()).toBe(404);
		await page.context().close();
	});
});

test.describe('limits of a user, on the Users page', () => {
	test('are set in a dialog, shown in the row, and cleared', async ({ page, api }) => {
		const editor = await createUser(api, 'editor');
		await page.goto('/users');
		const row = page.getByRole('row').filter({ hasText: editor.email });
		const aiCell = row.getByRole('cell').nth(4);
		await expect(aiCell).toHaveText('Default');

		await row.getByRole('button', { name: `AI limits: ${editor.email}` }).click();
		const dialog = page.getByRole('alertdialog', { name: `AI limits for ${editor.email}` });
		await expect(dialog.getByLabel('Per minute')).toHaveAttribute('placeholder', /^Default: \d+$/);
		await dialog.getByLabel('Per minute').fill('3');
		await dialog.getByLabel('Per day').fill('50');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(toast(page, 'AI limits saved')).toBeVisible();
		await expect(aiCell).toHaveText('3/min · 50/day');
		const id = await userId(api, editor.email);
		expect(
			(await api<{ users: { id: string; ai: object }[] }>('GET', '/api/users')).users.find((u) => u.id === id)!.ai,
		).toEqual({
			perMinute: 3,
			perDay: 50,
		});

		// the values are there to change, and the switch turns the help off
		await row.getByRole('button', { name: `AI limits: ${editor.email}` }).click();
		await expect(dialog.getByLabel('Per minute')).toHaveValue('3');
		await expect(dialog.getByLabel('Per day')).toHaveValue('50');
		await dialog.getByLabel('Turn the AI help off for this user').check();
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(aiCell).toHaveText('Off');
		const me = await (
			await page.request.get('/api/auth/me', { headers: { authorization: `Bearer ${editor.token}` } })
		).json();
		expect(me.ai).toMatchObject({ allowed: false, off: true });

		await row.getByRole('button', { name: `AI limits: ${editor.email}` }).click();
		await dialog.getByRole('button', { name: 'Use the defaults' }).click();
		await expect(toast(page, 'AI limits cleared')).toBeVisible();
		await expect(aiCell).toHaveText('Default');
		expect(
			(await api<{ users: { id: string; ai: object }[] }>('GET', '/api/users')).users.find((u) => u.id === id)!.ai,
		).toEqual({});
	});

	test('a limit out of its range is refused with a message', async ({ page, api }) => {
		const editor = await createUser(api, 'editor');
		await page.goto('/users');
		const row = page.getByRole('row').filter({ hasText: editor.email });
		await row.getByRole('button', { name: `AI limits: ${editor.email}` }).click();
		const dialog = page.getByRole('alertdialog', { name: `AI limits for ${editor.email}` });
		await dialog.getByLabel('Per minute').fill('0');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(toast(page, 'Each limit must be a whole number within its range.')).toBeVisible();
		await expect(row.getByRole('cell').nth(4)).toHaveText('Default');
	});
});
