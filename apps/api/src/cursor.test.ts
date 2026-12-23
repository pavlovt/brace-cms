import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'posts',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'rank', type: 'number', index: true },
			],
		},
	],
});

async function setup() {
	const app = await createApp({ config, db: openDb(':memory:') });
	const res = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await res.json()) as { token: string };
	const call = async (method: string, path: string, body?: unknown) => {
		const r = await app.request(path, {
			method,
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: r.status, body: await r.json() };
	};
	// ranks 1, 1, 2, 3, 3 and three entries without one, so ties and nulls fall on page boundaries
	for (const rank of [1, 1, 2, 3, 3, undefined, undefined, undefined]) {
		await call('POST', '/api/posts?publish=1', {
			title: `T${rank ?? 'none'}`,
			...(rank === undefined ? {} : { rank }),
		});
	}
	return call;
}

type Page = { docs: { id: string }[]; next: string | null; total: number | null };

/** Every entry, following `next` with pages of three. */
async function walk(call: Awaited<ReturnType<typeof setup>>, query: string) {
	const ids: string[] = [];
	let after: string | null = null;
	for (let guard = 0; guard < 10; guard++) {
		const res: { status: number; body: Page } = await call(
			'GET',
			`/api/posts?limit=3${query}${after ? `&after=${after}` : ''}`,
		);
		expect(res.status).toBe(200);
		ids.push(...res.body.docs.map((d) => d.id));
		if (!(after = res.body.next)) break;
	}
	return ids;
}

describe('paging with a cursor', () => {
	for (const sort of ['rank', '-rank', 'title', '-title', 'updatedAt', '-updatedAt']) {
		it(`gives every entry once, in the order of sort=${sort}`, async () => {
			const call = await setup();
			const whole = (await call('GET', `/api/posts?limit=100&sort=${sort}`)).body.docs.map((d: { id: string }) => d.id);
			expect(whole).toHaveLength(8);
			expect(await walk(call, `&sort=${sort}`)).toEqual(whole);
		});
	}

	it('works for drafts, and with a filter', async () => {
		const call = await setup();
		const whole = (await call('GET', '/api/posts?draft=1&limit=100&sort=-rank&where[rank][gte]=1')).body.docs.map(
			(d: { id: string }) => d.id,
		);
		expect(whole).toHaveLength(5);
		expect(await walk(call, '&draft=1&sort=-rank&where[rank][gte]=1')).toEqual(whole);
	});

	it('leaves the next out at the end', async () => {
		const call = await setup();
		expect((await call('GET', '/api/posts?limit=8')).body.next).toBeNull();
		expect((await call('GET', '/api/posts?limit=7')).body.next).toEqual(expect.any(String));
	});

	it('refuses a cursor with page, a made-up cursor, and one after a ranked search', async () => {
		const call = await setup();
		const { body } = await call('GET', '/api/posts?limit=2');
		expect((await call('GET', `/api/posts?after=${body.next}&page=2`)).status).toBe(400);
		expect((await call('GET', '/api/posts?after=nonsense')).status).toBe(400);
		expect((await call('GET', `/api/posts?after=${body.next}&search=${encodeURIComponent('title')}`)).status).toBe(400);
	});

	it('leaves the count out when asked, and still gives it otherwise', async () => {
		const call = await setup();
		expect((await call('GET', '/api/posts?total=0')).body.total).toBeNull();
		expect((await call('GET', '/api/posts')).body.total).toBe(8);
	});
});
