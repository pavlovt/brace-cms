// The panel of an order of the shop: its state and refunds, a refund that asks first, and cancelling, which refunds
// nothing. No test reaches Stripe: a refund is only asked about here, and made in the API's tests, as is an order made by
// Stripe's webhook, whose stock cancelling puts back. An order made by hand, as here, has no record of stock taken.
import { expect, field, test, toast, unique, type Api } from './fixtures.ts';

const eur = (amount: number) => ({ amount, currency: 'EUR' });

/** A product with stock, and a paid order of it, made by hand as an admin may. */
async function paidOrder(api: Api, over: Record<string, unknown> = {}) {
	const title = unique('Print');
	const good = await api<{ id: string }>('POST', '/api/goods?publish=1', { title, price: eur(1500), stock: 3 });
	const order = await api<{ id: string }>('POST', '/api/orders?publish=1', {
		state: 'paid',
		checkout: unique('cs_e2e').replace(' ', '_'),
		paymentIntent: unique('pi_e2e').replace(' ', '_'),
		email: 'buyer@example.com',
		lines: [{ product: good.id, title, quantity: 2, unit: eur(1500), total: eur(3000) }],
		total: eur(3000),
		refunded: eur(500),
		...over,
	});
	return { good: good.id, order: order.id };
}

test('shows the order, asks before a refund, and cancels with no refund, and no stock back for an order made by hand', async ({
	page,
	api,
}) => {
	const { good, order } = await paidOrder(api);
	await page.goto(`/orders/${order}`);
	const panel = page.getByRole('region', { name: 'Order', exact: true });
	await expect(panel.getByTestId('order-state')).toHaveText('Paid');
	await expect(panel.getByText('€5.00 of €30.00')).toBeVisible();
	await expect(panel.getByLabel('Amount to refund (EUR)')).toHaveValue('25.00');
	await expect(panel.getByText('Up to €25.00 can still be refunded.', { exact: false })).toBeVisible();

	// a refund asks first, with the amount; going back makes none, and the focus returns to the button
	const refund = panel.getByRole('button', { name: 'Refund…' });
	await panel.getByLabel('Amount to refund (EUR)').fill('10');
	await refund.click();
	const asking = page.getByRole('alertdialog', { name: 'Refund this order?' });
	await expect(asking).toContainText('€10.00 goes back to the customer through Stripe.');
	await expect(asking.getByRole('button', { name: 'Refund €10.00' })).toBeVisible();
	await asking.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(asking).toBeHidden();
	await expect(refund).toBeFocused();
	// more than is left is not asked about
	await panel.getByLabel('Amount to refund (EUR)').fill('25.01');
	await refund.click();
	await expect(panel.getByRole('status')).toHaveText('That is more than is left to refund.');
	await expect(asking).toBeHidden();

	await panel.getByRole('button', { name: 'Cancel order…' }).click();
	const cancelling = page.getByRole('alertdialog', { name: 'Cancel this order?' });
	await expect(cancelling).toContainText('No money is refunded');
	await cancelling.getByRole('button', { name: 'Cancel order', exact: true }).click();
	const done = 'Order cancelled. No stock was put back: the order’s note says why. No money was refunded.';
	await expect(toast(page, done)).toBeVisible();
	await expect(panel.getByTestId('order-state')).toHaveText('Cancelled');
	await expect(panel.getByRole('status')).toHaveText(done);
	await expect(panel.getByRole('button', { name: 'Cancel order…' })).toBeDisabled();
	// the money can still be refunded, separately
	await expect(refund).toBeEnabled();
	// the order was not made by the shop's checkout, so there is no record of stock it took
	expect((await api('GET', `/api/goods/${good}`)).stock).toBe(3);
	const stored = await api('GET', `/api/orders/${order}?draft=1`);
	expect(stored).toMatchObject({ state: 'cancelled', refunded: eur(500) });
	expect(stored.note).toContain('no money refunded');
	expect(stored.note).toContain('there is no record of the stock this order took');
	// the form shows the order as it is now
	await expect(field(page, 'Note')).toHaveValue(/no money refunded/);
});

test('offers nothing an order does not allow, and waits for unsaved changes', async ({ page, api }) => {
	// fulfilled, without a Stripe payment: neither a refund nor cancelling
	const { order: other } = await paidOrder(api, { state: 'fulfilled', paymentIntent: undefined });
	await page.goto(`/orders/${other}`);
	const shown = page.getByRole('region', { name: 'Order', exact: true });
	await expect(shown.getByTestId('order-state')).toHaveText('Fulfilled');
	await expect(shown.getByRole('button', { name: 'Refund…' })).toBeDisabled();
	await expect(shown.getByRole('button', { name: 'Cancel order…' })).toBeDisabled();
	await expect(shown.getByText('This order has no Stripe payment to refund.')).toBeVisible();

	const { order } = await paidOrder(api);
	await page.goto(`/orders/${order}`);
	const panel = page.getByRole('region', { name: 'Order', exact: true });
	await expect(panel.getByTestId('order-state')).toHaveText('Paid');
	// JSON that doesn't parse can't be saved yet, so the order isn't changed from under it
	await field(page, 'Shipping address').fill('{ "city": ');
	await panel.getByRole('button', { name: 'Cancel order…' }).click();
	await expect(panel.getByRole('status')).toHaveText('Save or discard your changes to this order first.');
	await expect(page.getByRole('alertdialog')).toBeHidden();
	expect((await api('GET', `/api/orders/${order}?draft=1`)).state).toBe('paid');
});
