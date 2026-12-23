// Logging in and out, the links sent by email, invites, and what each role sees.
import {
	baseURL,
	createUser,
	expect,
	field,
	linkIn,
	mailCount,
	mailsTo,
	mailTo,
	pageWithToken,
	test,
	toast,
	unique,
} from './fixtures.ts';

test.describe('without a session', () => {
	test.use({ storageState: { cookies: [], origins: [] } });

	test('pages lead to the login page', async ({ page }) => {
		await page.goto('/posts');
		await expect(page).toHaveURL(/\/login$/);
		await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
	});

	test('a wrong password is refused, and the right one logs in', async ({ page, api }) => {
		const user = await createUser(api, 'editor');
		await page.goto('/login');
		await page.getByLabel('Email', { exact: true }).fill(user.email);
		await page.getByLabel('Password').fill('not-the-password');
		await page.getByRole('button', { name: 'Log in' }).click();
		await expect(page.getByRole('alert')).toHaveText('Wrong email or password.');
		// the email stays in the form
		await expect(page.getByLabel('Email', { exact: true })).toHaveValue(user.email);

		await page.getByLabel('Password').fill(user.password);
		await page.getByRole('button', { name: 'Log in' }).click();
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByRole('heading', { level: 1, name: 'Content' })).toBeVisible();
	});

	test('an invite link makes an account', async ({ page, api }) => {
		const email = `${unique('invited').replace(' ', '-')}@example.com`;
		const invite = await api<{ token: string }>('POST', '/api/users/invites', { email, role: 'author' });
		await page.goto(`/invite/${invite.token}`);
		await expect(page.getByRole('heading', { name: 'Join Brace CMS' })).toBeVisible();
		await expect(page.getByText(email)).toBeVisible();
		await page.getByLabel('New password').fill('a-new-password');
		await page.getByRole('button', { name: 'Create account' }).click();
		await expect(page).toHaveURL(/\/$/);

		// the link works once
		await page.context().clearCookies();
		await page.goto(`/invite/${invite.token}`);
		await expect(page.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
	});

	test('a made-up invite link does not work', async ({ page }) => {
		await page.goto('/invite/not-a-token');
		await expect(page.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
	});

	test('a reset link by email sets a new password', async ({ page, api }) => {
		const user = await createUser(api, 'editor');
		const before = await mailCount();
		await page.goto('/login');
		await page.getByLabel('Your email').fill(user.email);
		await page.getByRole('button', { name: 'Email me a reset link' }).click();
		await expect(page.getByRole('status')).toHaveText(/a link is on its way/);

		const mail = await mailTo(user.email, before);
		await page.goto(linkIn(mail));
		await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
		await page.getByLabel('New password').fill('the-new-password');
		await page.getByRole('button', { name: 'Set password' }).click();
		await expect(page).toHaveURL(/\/login$/);

		await page.getByLabel('Email', { exact: true }).fill(user.email);
		await page.getByLabel('Password').fill('the-new-password');
		await page.getByRole('button', { name: 'Log in' }).click();
		await expect(page).toHaveURL(/\/$/);
	});

	test('a sign-in link by email logs in, once', async ({ page, api }) => {
		const user = await createUser(api, 'editor');
		const before = await mailCount();
		await page.goto('/login');
		await page.getByLabel('Your email').fill(user.email);
		await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
		await expect(page.getByRole('status')).toHaveText(/a link is on its way/);

		const link = linkIn(await mailTo(user.email, before));
		await page.goto(link);
		await page.getByRole('button', { name: 'Log in' }).click();
		await expect(page).toHaveURL(/\/$/);

		await page.context().clearCookies();
		await page.goto(link);
		await page.getByRole('button', { name: 'Log in' }).click();
		await expect(page.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
	});

	test('an address the API refuses is not answered with "a link is on its way"', async ({ page }) => {
		await page.goto('/login');
		// the browser takes it, the API does not
		await page.getByLabel('Your email').fill('ann@gmail');
		await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
		await expect(page.getByRole('status')).toHaveText('Must be an email address');
	});

	test('an unknown email gets the same answer and no mail', async ({ page, api }) => {
		const user = await createUser(api, 'editor');
		const before = await mailCount();
		await page.goto('/login');
		await page.getByLabel('Your email').fill('nobody@example.com');
		await page.getByRole('button', { name: 'Email me a reset link' }).click();
		await expect(page.getByRole('status')).toHaveText(/a link is on its way/);
		// mail goes out in the background, so a real user asks next: once their mail is in, an earlier one would be too
		await page.reload();
		await page.getByLabel('Your email').fill(user.email);
		await page.getByRole('button', { name: 'Email me a reset link' }).click();
		await mailTo(user.email, before);
		expect(await mailsTo('nobody@example.com')).toEqual([]);
	});
});

test('logging out ends the session', async ({ browser, api }) => {
	const user = await createUser(api, 'editor');
	const page = await pageWithToken(browser, user.token);
	await page.goto('/');
	await page.getByRole('button', { name: 'Log out' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.goto('/posts');
	await expect(page).toHaveURL(/\/login$/);
	await page.context().close();
});

test.describe('roles', () => {
	test('an editor sees content and the flags, but not the settings of an admin', async ({ browser, api }) => {
		const page = await pageWithToken(browser, (await createUser(api, 'editor')).token);
		await page.goto('/');
		const sidebar = page.locator('[data-sidebar=sidebar]');
		await expect(sidebar.getByRole('link', { name: 'Posts' })).toBeVisible();
		await expect(sidebar.getByRole('link', { name: 'Releases' })).toBeVisible();
		// the flags are the one part of Configuration an editor reads; the rest of the Settings group is for admins
		await expect(sidebar.getByRole('link', { name: 'Configuration' })).toBeVisible();
		await expect(sidebar.getByRole('link', { name: 'Users' })).toHaveCount(0);
		// and the settings pages themselves say no
		for (const path of ['/users', '/keys', '/webhooks', '/backups', '/audit']) {
			const res = await page.goto(path);
			expect(res?.status(), path).toBeGreaterThanOrEqual(400);
		}
		await page.context().close();
	});

	test('a role of the config sees only its collections, read only', async ({ browser, api }) => {
		await api('POST', '/api/posts?publish=1', { title: unique('Read only') });
		const page = await pageWithToken(browser, (await createUser(api, 'reviewer')).token);
		await page.goto('/');
		const sidebar = page.locator('[data-sidebar=sidebar]');
		await expect(sidebar.getByRole('link', { name: 'Posts' })).toBeVisible();
		await expect(sidebar.getByRole('link', { name: 'Pages' })).toHaveCount(0);
		await expect(sidebar.getByRole('link', { name: 'Releases' })).toHaveCount(0);
		await page.goto('/posts');
		await expect(page.getByRole('link', { name: /New/ })).toHaveCount(0);
		await page.context().close();
	});

	// an author's posts are the ones they made themselves
	const postBy = async (token: string, title: string) => {
		const res = await fetch(`${baseURL}/api/posts`, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ title }),
		});
		const text = await res.text();
		expect(res.ok, text).toBe(true);
		return JSON.parse(text) as { id: string };
	};

	test('an author saves their own draft but has no Publish button', async ({ browser, api }) => {
		const author = await createUser(api, 'author');
		const mine = await postBy(author.token, unique('Mine'));
		const page = await pageWithToken(browser, author.token);
		await page.goto(`/posts/${mine.id}`);
		await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0);
		const title = unique('Edited');
		await field(page, 'Title').fill(title);
		await page.getByRole('button', { name: 'Save draft' }).click();
		await expect(toast(page, 'Saved')).toBeVisible();
		expect((await api('GET', `/api/posts/${mine.id}?draft=1`)).title).toBe(title);
		await page.context().close();
	});

	test('an author sees the post of someone else read only', async ({ browser, api }) => {
		const author = await createUser(api, 'author');
		const theirs = await api('POST', '/api/posts', { title: unique('Theirs') });
		const page = await pageWithToken(browser, author.token);
		await page.goto(`/posts/${theirs.id}`);
		await expect(page.getByText('You can view this entry but not change it.')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
		await expect(field(page, 'Title')).toBeDisabled();
		await page.context().close();
	});

	test('an author deletes their own draft from the list, but not a published entry or the post of someone else', async ({
		browser,
		api,
	}) => {
		const author = await createUser(api, 'author');
		const draft = unique('Own draft');
		const published = unique('Own published');
		const theirs = unique('Theirs');
		await postBy(author.token, draft);
		const live = await postBy(author.token, published);
		await api('POST', `/api/posts/${live.id}/publish`);
		await api('POST', '/api/posts', { title: theirs });

		const page = await pageWithToken(browser, author.token);
		await page.goto('/posts');
		const row = (title: string) => page.getByRole('row').filter({ hasText: title });
		await expect(row(published)).toBeVisible();
		await expect(row(theirs)).toBeVisible();
		await expect(row(published).getByRole('button', { name: 'Delete' })).toHaveCount(0);
		await expect(row(theirs).getByRole('button', { name: 'Delete' })).toHaveCount(0);
		await row(draft).getByRole('button', { name: 'Delete' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
		await expect(toast(page, 'Deleted')).toBeVisible();
		await expect(row(draft)).toHaveCount(0);
		await page.context().close();
	});
});
