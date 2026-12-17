// Arabic is written right to left: what sits at the start or the end of a line follows the reading
// direction (side panels, close buttons, table headings, the check mark of a select), in `ar` and in `en`.
import { expect, field, test, unique } from './fixtures.ts';

const half = (page: { viewportSize(): { width: number } | null }) => page.viewportSize()!.width / 2;

test.describe('on a phone', () => {
	test.use({ viewport: { width: 500, height: 800 } });

	test('the menu opens from the start of the line', async ({ page }) => {
		for (const [path, label, atRight] of [
			['/ar/', 'تبديل الشريط الجانبي', true],
			['/', 'Toggle sidebar', false],
		] as const) {
			await page.goto(path);
			await page.getByRole('button', { name: label }).first().click();
			const panel = page.locator('[data-mobile=true]');
			await expect(panel).toBeVisible();
			// let the slide in finish
			await expect(async () => {
				const box = (await panel.boundingBox())!;
				expect(box.x + box.width / 2 > half(page)).toBe(atRight);
			}).toPass();
			await page.keyboard.press('Escape');
			await expect(panel).toHaveCount(0);
		}
	});
});

test('a side panel opens at the end of the line, with its close button', async ({ page, api }) => {
	const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });
	for (const [prefix, button, atRight] of [
		['/ar', 'السجل', false],
		['', 'History', true],
	] as const) {
		await page.goto(`${prefix}/posts/${id}`);
		await page.getByRole('button', { name: button, exact: true }).click();
		const panel = page.locator('[data-slot=sheet-content]');
		await expect(panel).toBeVisible();
		const close = panel.locator('[data-slot=sheet-close]');
		await expect(async () => {
			const box = (await panel.boundingBox())!;
			const x = (await close.boundingBox())!.x;
			// the panel hugs one side of the window, and the cross is in the corner at its end
			expect(box.x + box.width / 2 > half(page)).toBe(atRight);
			expect(x > box.x + box.width / 2).toBe(atRight);
		}).toPass();
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
	}
});

test('table headings start where the line starts', async ({ page }, testInfo) => {
	await page.goto('/ar/posts');
	const heading = page.locator('th').first();
	await expect(heading).toBeVisible();
	expect(await heading.evaluate((th) => getComputedStyle(th).textAlign)).toBe('start');
	await testInfo.attach('posts-ar', { body: await page.screenshot(), contentType: 'image/png' });
});

test('the check mark of a select is at the end of its option', async ({ page, api }) => {
	const { id } = await api<{ id: string }>('POST', '/api/posts', { title: unique('Post') });
	for (const [prefix, endSide, startSide] of [
		['/ar', 'Left', 'Right'],
		['', 'Right', 'Left'],
	] as const) {
		await page.goto(`${prefix}/posts/${id}`);
		await field(page, 'Category').click();
		const option = page.locator('[data-slot=select-item]').first();
		await expect(option).toBeVisible();
		// room for the check mark at the end, a little at the start
		const padding = await option.evaluate(
			(el, [end, start]) => {
				const style = getComputedStyle(el) as unknown as Record<string, string>;
				return [parseFloat(style[`padding${end}`]), parseFloat(style[`padding${start}`])];
			},
			[endSide, startSide],
		);
		expect(padding[0], `${prefix || 'en'}: ${padding}`).toBeGreaterThan(padding[1]);
		await page.keyboard.press('Escape');
	}
});
