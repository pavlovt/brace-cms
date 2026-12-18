import { describe, expect, it } from 'vitest';
import {
	addToCart,
	cartCount,
	cartTotal,
	checkoutItems,
	fill,
	formatDate,
	formatMoney,
	href,
	isSort,
	messages,
	parseCart,
	pickLocale,
	priceRange,
	richTextHtml,
	setQuantity,
	soldOut,
	type Product,
} from './index.js';

const line = { product: 'a', title: 'A', slug: 'a', unit: { amount: 1000, currency: 'EUR' } };

describe('locales', () => {
	it('builds addresses and picks a language', () => {
		expect(href('es', 'shop', 'x')).toBe('/es/shop/x');
		expect(href('en')).toBe('/en');
		expect(href('en', '/blog/', 'a b')).toBe('/en/blog/a b');
		expect(pickLocale('es-ES,es;q=0.9,en;q=0.8')).toBe('es');
		expect(pickLocale('fr,de')).toBe('en');
		expect(pickLocale(null)).toBe('en');
	});
	it('has the same words in both languages', () => {
		const keys = (o: object, p = ''): string[] =>
			Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
		expect(keys(messages.es)).toEqual(keys(messages.en));
	});
	it('fills only the names it is given', () => {
		expect(fill('Only {n} left', { n: 3 })).toBe('Only 3 left');
		expect(fill('{constructor}', {})).toBe('{constructor}');
	});
});

describe('cart', () => {
	it('adds, counts, changes and removes lines', () => {
		let cart = addToCart([], line);
		cart = addToCart(cart, line, 2);
		cart = addToCart(cart, { ...line, variant: '1 kg' });
		expect(cart.map((l) => [l.variant ?? '', l.quantity])).toEqual([
			['', 3],
			['1 kg', 1],
		]);
		expect(cartCount(cart)).toBe(4);
		expect(cartTotal(cart)).toEqual({ amount: 4000, currency: 'EUR' });
		expect(checkoutItems(cart)).toEqual([{ product: 'a', quantity: 3 }, { product: 'a', variant: '1 kg', quantity: 1 }]);
		cart = setQuantity(cart, { product: 'a' }, 5);
		expect(cart[0].quantity).toBe(5);
		expect(setQuantity(cart, { product: 'a', variant: '1 kg' }, 0)).toHaveLength(1);
		expect(setQuantity(cart, { product: 'a' }, 500)[0].quantity).toBe(99);
	});
	it('reads back only what is a cart', () => {
		expect(parseCart(null)).toEqual([]);
		expect(parseCart('nope')).toEqual([]);
		expect(parseCart('{"a":1}')).toEqual([]);
		expect(parseCart(JSON.stringify([{ ...line, quantity: 2 }, { product: 5 }, { ...line, quantity: 0 }]))).toHaveLength(1);
	});
});

describe('rich text', () => {
	it('escapes text and drops links that are not safe', () => {
		const doc = {
			type: 'doc',
			content: [
				{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '<b>Hi</b>' }] },
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
						{ type: 'text', text: ' fine', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://a.example/?a=1&b="2"' } }] },
					],
				},
			],
		};
		expect(richTextHtml(doc)).toBe(
			'<h2>&lt;b&gt;Hi&lt;/b&gt;</h2><p>ok<a href="https://a.example/?a=1&amp;b=&quot;2&quot;"><strong> fine</strong></a></p>',
		);
		expect(richTextHtml(null)).toBe('');
	});
});

describe('format', () => {
	const product = (over: Partial<Product>): Product => ({ id: 'p', title: 'P', slug: 'p', price: { amount: 100, currency: 'EUR' }, ...over });
	it('formats money and dates by language', () => {
		expect(formatMoney({ amount: 1290, currency: 'EUR' }, 'en')).toBe('€12.90');
		expect(formatMoney({ amount: 1290, currency: 'EUR' }, 'es').replace(/\s/g, ' ')).toBe('12,90 €');
		expect(formatDate('2026-11-20', 'en')).toBe('20 November 2026');
		expect(formatDate('2026-11-20', 'es')).toBe('20 de noviembre de 2026');
	});
	it('finds the lowest price and what is sold out', () => {
		const p = product({
			variants: [
				{ name: '250 g', price: { amount: 1290, currency: 'EUR' }, stock: 0 },
				{ name: '1 kg', price: { amount: 4200, currency: 'EUR' }, stock: 0 },
			],
		});
		expect(priceRange(p)).toEqual({ from: { amount: 1290, currency: 'EUR' }, varies: true });
		expect(soldOut(p)).toBe(true);
		expect(soldOut(product({ stock: 3 }))).toBe(false);
		expect(soldOut(product({ stock: null }))).toBe(false);
	});
	it('takes only known sorts', () => {
		expect(isSort('price')).toBe(true);
		for (const bad of ['constructor', '__proto__', 'toString', undefined, 'price.amount']) expect(isSort(bad)).toBe(false);
	});
});

describe('checkoutError', () => {
	it('names why the CMS refused', async () => {
		const { ApiError, checkoutError } = await import('./index.js');
		expect(checkoutError(new ApiError(404, { error: 'not_found' }))).toBe('unavailable');
		expect(checkoutError(new ApiError(404, { error: 'not_found', item: 0 }))).toBe('not_found');
		expect(checkoutError(new ApiError(409, { error: 'out_of_stock', item: 1 }))).toBe('out_of_stock');
		expect(checkoutError(new ApiError(429, { error: 'too_many' }))).toBe('too_many');
		expect(checkoutError(new ApiError(502, null))).toBe('other');
		expect(checkoutError(new TypeError('fetch failed'))).toBe('other');
	});
});
