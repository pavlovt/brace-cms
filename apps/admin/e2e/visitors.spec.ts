// The accounts of the site's visitors: the list, search, disabling and deleting, and what deleting leaves in the shop.
import { request } from '@playwright/test';
import { baseURL, expect, linkIn, mailTo, test, totp, unique } from './fixtures.ts';

/** Signs a visitor up the way the site does, and verifies the email if asked. */
async function signUp(verify = false) {
	const email = `${unique('visitor').replace(' ', '-')}@example.com`;
	const site = await request.newContext({ baseURL });
	const res = await site.post('/api/visitors/signup', { data: { email, password: 'visitor-password' } });
	expect(res.ok(), await res.text()).toBe(true);
	if (verify) {
		const token = linkIn(await mailTo(email))
			.split('/')
			.pop();
		const confirmed = await site.post('/api/visitors/verify/confirm', {
			data: { token, password: 'visitor-password' },
		});
		expect(confirmed.ok(), await confirmed.text()).toBe(true);
	}
	await site.dispose();
	return email;
}

/** What a log in with the password answers: a session, or a ticket for the code step. */
const loginAnswer = async (email: string) => {
	const site = await request.newContext({ baseURL });
	const res = await site.post('/api/visitors/login', { data: { email, password: 'visitor-password' } });
	const body = (await res.json()) as { token?: string; twoFactor?: boolean };
	await site.dispose();
	return body;
};

const login = async (email: string) => {
	const site = await request.newContext({ baseURL });
	const status = (await site.post('/api/visitors/login', { data: { email, password: 'visitor-password' } })).status();
	await site.dispose();
	return status;
};

test('visitors are listed with their state, and found by email', async ({ page }) => {
	const fresh = await signUp();
	const verified = await signUp(true);
	await page.goto('/visitors');
	await expect(page.getByRole('row').filter({ hasText: fresh })).toContainText('Not verified');
	await expect(page.getByRole('row').filter({ hasText: verified })).toContainText('Verified');

	await page.getByRole('searchbox', { name: 'Search by email' }).fill(verified);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByRole('row').filter({ hasText: '@example.com' })).toHaveCount(1);
	await page.getByRole('searchbox', { name: 'Search by email' }).fill('nobody-at-all@example.com');
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(page.getByText('No visitors.')).toBeVisible();
});

test('a disabled visitor can’t log in until enabled again', async ({ page }) => {
	const email = await signUp(true);
	expect(await login(email)).toBe(200);
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Disable' }).click();
	await expect(row).toContainText('Disabled');
	expect(await login(email)).not.toBe(200);
	await row.getByRole('button', { name: 'Enable' }).click();
	await expect(row).toContainText('Verified');
	expect(await login(email)).toBe(200);
});

test('a visitor is deleted after asking', async ({ page }) => {
	const email = await signUp();
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Delete' }).click();
	await page.getByRole('alertdialog', { name: 'Are you sure?' }).getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);
});

test('deleting a visitor who bought something keeps the order, without the link to them', async ({ page, api }) => {
	const email = await signUp();
	const [visitor] = await api<{ id: string }[]>('GET', `/api/visitors?search=${encodeURIComponent(email)}`);
	const eur = (amount: number) => ({ amount, currency: 'EUR' });
	const title = unique('Print');
	const good = await api<{ id: string }>('POST', '/api/goods?publish=1', { title, price: eur(1500), stock: 3 });
	const buyer = `${unique('buyer').replace(' ', '-')}@example.com`;
	const order = await api<{ id: string }>('POST', '/api/orders?publish=1', {
		state: 'paid',
		checkout: unique('cs_e2e').replace(' ', '_'),
		email: buyer,
		visitor: visitor.id,
		lines: [{ product: good.id, title, quantity: 1, unit: eur(1500), total: eur(1500) }],
		total: eur(1500),
		refunded: eur(0),
	});
	expect((await api('GET', `/api/orders/${order.id}`)).visitor).toBe(visitor.id);
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Delete' }).click();
	await page.getByRole('alertdialog', { name: 'Are you sure?' }).getByRole('button', { name: 'Delete' }).click();
	await expect(row).toHaveCount(0);
	// the shop keeps its books: the order, its buyer and its lines stay, and nothing names the visitor in the published or the draft copy
	for (const query of ['', '?draft=1']) {
		const kept = await api('GET', `/api/orders/${order.id}${query}`);
		expect(kept.email, query).toBe(buyer);
		expect(kept.lines, query).toHaveLength(1);
		expect(kept, query).not.toHaveProperty('visitor');
	}
	await page.goto(`/orders/${order.id}`);
	await expect(page.getByRole('region', { name: 'Order', exact: true }).getByTestId('order-state')).toHaveText('Paid');
});
test('saying no to deleting a visitor keeps them', async ({ page }) => {
	const email = await signUp();
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Delete' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Are you sure?' });
	await expect(dialog).toContainText(email);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toHaveCount(0);
	await page.waitForLoadState('networkidle');
	await page.reload();
	await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(1);
});

/** Turns on two-factor login for a visitor, the way the site's own page would. */
async function turnOnTwoFactor(email: string) {
	const site = await request.newContext({ baseURL });
	const login = await site.post('/api/visitors/login', { data: { email, password: 'visitor-password' } });
	const { token } = await login.json();
	const headers = { authorization: `Bearer ${token}` };
	const setup = await site.post('/api/visitors/two-factor/setup', { headers });
	expect(setup.ok(), await setup.text()).toBe(true);
	const { secret } = await setup.json();
	const enabled = await site.post('/api/visitors/two-factor/enable', {
		headers,
		data: { code: totp(secret), password: 'visitor-password' },
	});
	expect(enabled.ok(), await enabled.text()).toBe(true);
	await site.dispose();
}

test('saying no to turning off the two-factor login of a visitor keeps it, and yes turns it off', async ({ page }) => {
	const email = await signUp(true);
	await turnOnTwoFactor(email);
	expect(await loginAnswer(email)).toMatchObject({ twoFactor: true });
	await page.goto(`/visitors?search=${encodeURIComponent(email)}`);
	const row = page.getByRole('row').filter({ hasText: email });
	await row.getByRole('button', { name: 'Turn off two-factor' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Are you sure?' });
	await expect(dialog).toContainText(email);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toHaveCount(0);
	await page.waitForLoadState('networkidle');
	await page.reload();
	await expect(row.getByRole('button', { name: 'Turn off two-factor' })).toBeVisible();

	await row.getByRole('button', { name: 'Turn off two-factor' }).click();
	await dialog.getByRole('button', { name: 'Turn off two-factor' }).click();
	await expect(row.getByRole('button', { name: 'Turn off two-factor' })).toHaveCount(0);
	// the password is enough again
	expect(await loginAnswer(email)).toMatchObject({ token: expect.any(String) });
});
