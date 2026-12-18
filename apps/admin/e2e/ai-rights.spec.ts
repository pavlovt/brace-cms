// The AI page for an admin who stops being one while the page is open. It makes a second admin, which the user tests
// ("the last admin can't stop being one") must not see, so it runs alone after the rest (the `rights` project).
import { createUser, expect, pageWithToken, test } from './fixtures.ts';

test.describe.configure({ mode: 'serial' });

test('a role that lost the right is told the limits could not be saved', async ({ browser, api }) => {
	const admin = await createUser(api, 'admin');
	const page = await pageWithToken(browser, admin.token);
	await page.goto('/configuration/ai');
	const main = page.getByRole('main').last();
	await main.getByLabel('Per minute').fill('500');
	// the admin is made an editor after the page was opened, so the API refuses the save
	const { users } = await api<{ users: { id: string; email: string }[] }>('GET', '/api/users');
	const id = users.find((u) => u.email === admin.email)!.id;
	await api('PATCH', `/api/users/${id}`, { role: 'editor' });
	await main.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByText('The limits could not be saved.')).toBeVisible();
	await page.context().close();
	// the second admin is not left behind
	await api('DELETE', `/api/users/${id}`);
});
