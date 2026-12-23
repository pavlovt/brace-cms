import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { generateTypes } from './typegen.ts';
import { exportData, importData } from './transfer.ts';

const config = defineConfig({
	collections: [
		{
			slug: 'products',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'price', type: 'money', min: 0 },
				{ name: 'deposit', type: 'money', currency: 'EUR' },
				{ name: 'note', type: 'text' },
			],
		},
	],
});

let app: Awaited<ReturnType<typeof createApp>>;
let token: string;
const send = async (method: string, path: string, body?: unknown, auth = true) => {
	const res = await app.request(path, {
		method,
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(auth && token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as any };
};

const price = (amount: number, currency = 'EUR') => ({ amount, currency });

beforeEach(async () => {
	app = await createApp({ config, db: openDb(':memory:') });
	token = '';
	token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body.token;
});

describe('the money field in the API', () => {
	it('stores and returns the value as it was sent, never as a decimal', async () => {
		const made = await send('POST', '/api/products', { title: 'A', price: price(1250), deposit: price(500) });
		expect(made.status).toBe(201);
		expect(made.body.price).toEqual({ amount: 1250, currency: 'EUR' });
		const read = await send('GET', `/api/products/${made.body.id}?draft=1`);
		expect(read.body.price).toEqual({ amount: 1250, currency: 'EUR' });
		const patched = await send('PATCH', `/api/products/${made.body.id}`, { price: price(1999, 'USD') });
		expect(patched.body.price).toEqual({ amount: 1999, currency: 'USD' });
	});

	it('refuses decimals, text, other currencies than a fixed one, and limits', async () => {
		const bad = async (data: Record<string, unknown>) => await send('POST', '/api/products', { title: 'A', ...data });
		for (const amount of [12.5, '1250', Number.NaN]) {
			const res = await bad({ price: { amount, currency: 'EUR' } });
			expect(res.status, String(amount)).toBe(400);
			expect(Object.keys(res.body.issues)).toEqual(['price.amount']);
		}
		expect(Object.keys((await bad({ price: price(-1) })).body.issues)).toEqual(['price.amount']);
		expect((await bad({ price: { amount: 1, currency: 'eur' } })).body.issues).toHaveProperty(['price.currency']);
		expect((await bad({ deposit: price(5, 'USD') })).body.issues).toEqual({ 'deposit.currency': ['Must be EUR'] });
		expect((await bad({ price: '12.50' })).status).toBe(400);
	});

	it('keeps its changes in the versions and sends it in webhooks and in an export, unchanged', async () => {
		const bodies: string[] = [];
		const webhookFetch = (async (_url: string, init: RequestInit) => {
			bodies.push(String(init.body));
			return new Response(null, { status: 200 });
		}) as unknown as typeof fetch;
		const db = openDb(':memory:');
		app = await createApp({ config, db, webhookFetch });
		token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token;
		await send('POST', '/api/webhooks', { name: 'Site', url: 'https://example.com/hook', events: ['entry.publish'] });
		const made = await send('POST', '/api/products?publish=1', { title: 'A', price: price(1250) });
		await send('PATCH', `/api/products/${made.body.id}`, { price: price(1300) });
		await vi.waitFor(() =>
			expect(bodies.some((b) => b.includes('"price":{"amount":1250,"currency":"EUR"}'))).toBe(true),
		);
		const versions = db.prepare("SELECT data FROM versions WHERE collection = 'products' ORDER BY id").all() as {
			data: string;
		}[];
		expect(versions.map((v) => JSON.parse(v.data).price.amount)).toEqual([1250, 1250, 1300]);

		const file = JSON.parse(JSON.stringify(exportData(db, config)));
		expect(file.entries[0].data.price).toEqual({ amount: 1300, currency: 'EUR' });
		const to = openDb(':memory:');
		expect(importData(to, config, file)).toEqual({ created: 1, updated: 0, problems: [] });
		expect(JSON.parse((to.prepare('SELECT data FROM entries').get() as { data: string }).data).price).toEqual({
			amount: 1300,
			currency: 'EUR',
		});
	});

	it('refuses a decimal amount in an import', () => {
		const db = openDb(':memory:');
		const result = importData(db, config, {
			entries: [{ collection: 'products', data: { title: 'A', price: { amount: 12.5, currency: 'EUR' } } }],
		});
		expect(result.created).toBe(0);
		expect(result.problems.length).toBe(1);
		expect(JSON.stringify(result.problems)).toContain('price.amount');
	});

	it('is not searched', async () => {
		await send('POST', '/api/products?publish=1', { title: 'Alpha', price: price(7391846, 'EUR') });
		for (const term of ['7391846', 'EUR', 'amount']) {
			expect((await send('GET', `/api/products?search=${term}`)).body.total, term).toBe(0);
		}
		expect((await send('GET', '/api/products?search=Alpha')).body.total).toBe(1);
	});
});

describe('where and sort on a money field', () => {
	const titles = async (query: string) =>
		(await send('GET', `/api/products?${query}`)).body.docs.map((d: { title: string }) => d.title);

	beforeEach(async () => {
		for (const [title, value] of [
			['cheap', price(500)],
			['mid', price(1250)],
			['dear', price(9900)],
			['dollars', price(1300, 'USD')],
		] as const) {
			await send('POST', '/api/products?publish=1', { title, price: value });
		}
		await send('POST', '/api/products?publish=1', { title: 'free' });
	});

	it('filters on the amount and the currency', async () => {
		expect(await titles('where[price.amount][gte]=1250&sort=price.amount')).toEqual(['mid', 'dollars', 'dear']);
		expect(await titles('where[price.amount][lt]=1250&sort=price.amount')).toEqual(['cheap']);
		expect(await titles('where[price.amount][eq]=1250')).toEqual(['mid']);
		expect((await titles('where[price.amount][in]=500,9900')).sort()).toEqual(['cheap', 'dear']);
		expect(await titles('where[price.currency][eq]=USD')).toEqual(['dollars']);
		// capitals are how currencies are stored
		expect(await titles('where[price.currency][eq]=usd')).toEqual(['dollars']);
		expect((await titles('where[price.currency][ne]=USD')).sort()).toEqual(['cheap', 'dear', 'free', 'mid']);
		expect(await titles('where[price.amount][gte]=1000&where[price.currency][eq]=EUR&sort=-price.amount')).toEqual([
			'dear',
			'mid',
		]);
		expect(await titles('where[price][exists]=false')).toEqual(['free']);
		expect(await titles('where[price.amount][exists]=false')).toEqual(['free']);
	});

	it('sorts on the amount, whichever way it is asked for, and pages by it', async () => {
		expect(await titles('sort=price.amount&where[price][exists]=true')).toEqual(['cheap', 'mid', 'dollars', 'dear']);
		expect(await titles('sort=-price.amount&where[price][exists]=true')).toEqual(['dear', 'dollars', 'mid', 'cheap']);
		expect(await titles('sort=price&where[price][exists]=true')).toEqual(['cheap', 'mid', 'dollars', 'dear']);
		expect(await titles('sort=-price&where[price][exists]=true')).toEqual(['dear', 'dollars', 'mid', 'cheap']);
		expect((await titles('sort=price.currency&where[price][exists]=true')).slice(-1)).toEqual(['dollars']);
		const first = await send('GET', '/api/products?sort=price.amount&where[price][exists]=true&limit=2');
		expect(first.body.docs.map((d: { title: string }) => d.title)).toEqual(['cheap', 'mid']);
		const next = await send(
			'GET',
			`/api/products?sort=price.amount&where[price][exists]=true&limit=2&after=${first.body.next}`,
		);
		expect(next.body.docs.map((d: { title: string }) => d.title)).toEqual(['dollars', 'dear']);
	});

	it('filters the published copy, not a draft that has changed', async () => {
		const id = (await send('GET', '/api/products?where[price.amount][eq]=500')).body.docs[0].id;
		await send('PATCH', `/api/products/${id}`, { price: price(100000) });
		expect(await titles('where[price.amount][gte]=100000')).toEqual([]);
		expect(await titles('draft=1&where[price.amount][gte]=100000')).toEqual(['cheap']);
	});

	it('refuses what it can’t filter or sort on, and a name that is no field', async () => {
		const refused = async (query: string) => {
			const res = await send('GET', `/api/products?${query}`);
			expect(res.status, query).toBe(400);
			return res.body.issues;
		};
		// a part that doesn't exist, a part of a field that isn't money, a missing field
		for (const name of [
			'price.nope',
			'title.amount',
			'nope.amount',
			'price.',
			'.amount',
			'price.amount.x',
			'price..amount',
		]) {
			await refused(`where[${name}][eq]=1`);
			await refused(`sort=${name}`);
		}
		// names that an object would take for its own
		for (const name of [
			'constructor',
			'__proto__',
			'price.constructor',
			'price.__proto__',
			'price.toString',
			'constructor.amount',
			'__proto__.amount',
			'constructor.currency',
			'hasOwnProperty.amount',
		]) {
			await refused(`where[${name}][eq]=1`);
			await refused(`sort=${name}`);
			await refused(`sort=-${name}`);
		}
		expect(await refused('where[price.amount][gte]=12.5')).toEqual({
			'where[price.amount][gte]': ['Must be a whole number of the smallest currency unit, such as cents'],
		});
		for (const value of ['abc', '', '1e3', '0x10', ' 5', '9007199254740993']) {
			await refused(`where[price.amount][eq]=${encodeURIComponent(value)}`);
		}
		expect(await refused('where[price.amount][contains]=1')).toEqual({
			'where[price.amount][contains]': ['Unknown operator "contains"; use eq, ne, in, nin, lt, lte, gt, gte, exists'],
		});
		expect(await refused('where[price][gt]=1')).toEqual({ 'where[price][gt]': ['Unknown operator "gt"; use exists'] });
	});

	it('keeps the values out of the SQL text', async () => {
		const attack = "1' OR '1'='1";
		await send('GET', `/api/products?where[price.currency][eq]=${encodeURIComponent(attack)}`);
		expect(await titles(`where[price.currency][eq]=${encodeURIComponent(attack)}`)).toEqual([]);
		expect(await titles(`where[price.currency][in]=${encodeURIComponent(`EUR,${attack}`)}&sort=price.amount`)).toEqual([
			'cheap',
			'mid',
			'dear',
		]);
	});
});

describe('the types made for a money field', () => {
	it('say the amount and the currency, and name the parts to filter and sort by', () => {
		const types = generateTypes(config);
		expect(types).toContain('price?: { amount: number; currency: string } | null;');
		expect(types).toContain('deposit?: { amount: number; currency: "EUR" } | null;');
		expect(types).toContain('"price.amount"?: brace.NumberFilter;');
		expect(types).toContain('"price.currency"?: brace.TextFilter;');
		expect(types).toContain('"price" | "price.amount" | "price.currency"');
	});
});

describe('a body with keys that exist on every object', () => {
	it('is a 400 for unknown fields, not a 500', async () => {
		const made = await send('POST', '/api/products', { title: 'A' });
		for (const key of ['constructor', '__proto__', 'toString']) {
			const raw = `{"title":"B","${key}":1}`;
			for (const [method, path] of [
				['POST', '/api/products'],
				['PATCH', `/api/products/${made.body.id}`],
			]) {
				const res = await app.request(path, {
					method,
					headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
					body: raw,
				});
				expect(res.status, `${method} ${key}`).toBe(400);
			}
		}
	});
});
