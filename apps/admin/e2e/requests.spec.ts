// The admin's form actions as a request by hand sends them: what no page of the admin posts must change nothing.
import type { Page } from '@playwright/test';
import { baseURL, expect, test, unique } from './fixtures.ts';

/** A form action of the admin, with the admin's session, and its result. */
const act = async (page: Page, path: string, form: Record<string, string>) => {
	const res = await page.request.post(path, {
		form,
		headers: { origin: baseURL, accept: 'application/json', 'x-sveltekit-action': 'true' },
	});
	return (await res.json()) as { type: string; status?: number };
};

test('a save does not let the id change the API path', async ({ page, api }) => {
	const name = unique('Path');
	const { id } = await api('POST', '/api/authors', { name });
	// an id with a ?, which unencoded would end the path at the entry before it
	const result = await act(page, `/authors/${id}%3Fx?/save`, { doc: JSON.stringify({ name: unique('Changed') }) });
	expect(result.type).not.toBe('success');
	expect((await api('GET', `/api/authors/${id}?draft=1`)).name).toBe(name);
});

test('a bulk change of a number to text is refused, not saved as empty', async ({ page, api }) => {
	const { id } = await api('POST', '/api/authors', { name: unique('Fee'), fee: 7 });
	const result = await act(page, '/authors?/bulk', {
		id,
		action: 'set',
		field: 'fee',
		type: 'number',
		value: 'twelve',
	});
	expect(result).toMatchObject({ type: 'failure', status: 400 });
	expect((await api('GET', `/api/authors/${id}?draft=1`)).fee).toBe(7);
});

test('the site switcher goes back only to a path of the admin', async ({ page }) => {
	for (const back of ['/\\evil.example', '//evil.example', '/\t/evil.example']) {
		const res = await page.request.post('/site', {
			form: { site: '', back },
			headers: { origin: baseURL },
			maxRedirects: 0,
		});
		expect(res.status(), back).toBe(303);
		expect(res.headers().location, back).toBe('/');
	}
});
