// Field access in the admin: a field the role can't read is left out of the entry page, its history and its list, and
// a field the role can't change is shown disabled. In both cases a save by that role keeps the value.
import { createUser, expect, field, pageWithToken, test, unique } from './fixtures.ts';

const newAuthor = (api: <T = any>(method: string, path: string, body?: unknown) => Promise<T>) =>
	api('POST', '/api/authors', { name: unique('Writer'), fee: 500, agent: 'Agnes' });

test('a field the role can not read is not on the entry page, and a save keeps its value', async ({ browser, api }) => {
	const editor = await createUser(api, 'editor');
	const author = await newAuthor(api);
	const page = await pageWithToken(browser, editor.token);
	await page.goto(`/authors/${author.id}`);
	await expect(field(page, 'Name')).toBeVisible();
	await expect(page.getByLabel('Fee')).toHaveCount(0);

	const name = unique('Renamed');
	await field(page, 'Name').fill(name);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect.poll(async () => (await api('GET', `/api/authors/${author.id}?draft=1`)).name).toBe(name);
	expect((await api('GET', `/api/authors/${author.id}?draft=1`)).fee).toBe(500);
	await page.context().close();
});

test('a field the role can not change is shown disabled, and keeps its value after a save', async ({
	browser,
	api,
}) => {
	const editor = await createUser(api, 'editor');
	const author = await newAuthor(api);
	const page = await pageWithToken(browser, editor.token);
	await page.goto(`/authors/${author.id}`);
	await expect(field(page, 'Agent')).toBeDisabled();
	await expect(field(page, 'Agent')).toHaveValue('Agnes');
	await expect(field(page, 'Name')).toBeEnabled();

	const name = unique('Renamed');
	await field(page, 'Name').fill(name);
	await page.getByRole('button', { name: 'Save draft' }).click();
	await expect.poll(async () => (await api('GET', `/api/authors/${author.id}?draft=1`)).name).toBe(name);
	expect((await api('GET', `/api/authors/${author.id}?draft=1`)).agent).toBe('Agnes');
	await page.context().close();
});

test('the history of an entry does not show a field the role can not read', async ({ browser, api }) => {
	const editor = await createUser(api, 'editor');
	const author = await newAuthor(api);
	await api('PATCH', `/api/authors/${author.id}`, { fee: 900 });
	await api('PATCH', `/api/authors/${author.id}`, { fee: 1200, bio: 'Changed' });
	const page = await pageWithToken(browser, editor.token);
	await page.goto(`/authors/${author.id}`);
	await page.getByRole('button', { name: 'History' }).click();
	const panel = page.getByRole('dialog');
	await expect(panel).toBeVisible();
	await panel.locator('ol button').last().click();
	await expect(panel.getByText('Bio')).toBeVisible();
	await expect(panel.getByText('Fee')).toHaveCount(0);
	await page.context().close();
});

test('the list neither shows nor sorts by a field the role can not read', async ({ browser, api }) => {
	const editor = await createUser(api, 'editor');
	await newAuthor(api);
	const page = await pageWithToken(browser, editor.token);
	await page.goto('/authors');
	await expect(page.getByRole('columnheader', { name: 'Name' })).toBeVisible();
	await expect(page.getByRole('columnheader', { name: 'Fee' })).toHaveCount(0);
	await page.locator('details').filter({ hasText: 'Columns' }).locator('summary').click();
	await expect(page.getByRole('checkbox', { name: 'Fee' })).toHaveCount(0);

	// asking for the sort in the address falls back to the default one, with no error page
	const res = await page.goto('/authors?sort=fee');
	expect(res?.status()).toBe(200);
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Authors');
	await page.context().close();
});
