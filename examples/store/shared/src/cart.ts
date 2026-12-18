// The cart lives in the browser only (localStorage); the server never has one. At checkout the CMS reads each price
// again, so what is kept here is for showing, not for trusting.
import type { CartItem } from './api.js';
import type { Money } from './types.js';

export interface CartLine {
	product: string;
	variant?: string;
	quantity: number;
	/** For showing in the cart: the title, the price and the picture as they were when it was added. */
	title: string;
	slug: string;
	unit: Money;
	image?: string;
}
export type Cart = CartLine[];

export const cartKey = 'store-cart';
export const maxQuantity = 99;

const same = (a: { product: string; variant?: string }, b: { product: string; variant?: string }) =>
	a.product === b.product && (a.variant ?? '') === (b.variant ?? '');

export function addToCart(cart: Cart, line: Omit<CartLine, 'quantity'>, quantity = 1): Cart {
	const found = cart.find((l) => same(l, line));
	if (!found) return [...cart, { ...line, quantity: Math.min(quantity, maxQuantity) }];
	return cart.map((l) => (l === found ? { ...l, quantity: Math.min(l.quantity + quantity, maxQuantity) } : l));
}

/** Sets a quantity; 0 or less takes the line out. */
export function setQuantity(cart: Cart, line: { product: string; variant?: string }, quantity: number): Cart {
	if (!Number.isFinite(quantity) || quantity < 1) return cart.filter((l) => !same(l, line));
	return cart.map((l) => (same(l, line) ? { ...l, quantity: Math.min(Math.floor(quantity), maxQuantity) } : l));
}

export const cartCount = (cart: Cart) => cart.reduce((n, l) => n + l.quantity, 0);
export const cartTotal = (cart: Cart): Money => ({
	amount: cart.reduce((sum, l) => sum + l.unit.amount * l.quantity, 0),
	currency: cart[0]?.unit.currency ?? 'EUR',
});
export const checkoutItems = (cart: Cart): CartItem[] =>
	cart.map((l) => ({ product: l.product, ...(l.variant ? { variant: l.variant } : {}), quantity: l.quantity }));

/** What was kept, or an empty cart when it is missing, damaged or from a stranger's edit. */
export function parseCart(text: string | null): Cart {
	try {
		const value: unknown = JSON.parse(text ?? '[]');
		if (!Array.isArray(value)) return [];
		return value
			.filter(
				(l): l is CartLine =>
					typeof l?.product === 'string' &&
					typeof l.title === 'string' &&
					typeof l.slug === 'string' &&
					Number.isInteger(l.quantity) &&
					l.quantity >= 1 &&
					typeof l.unit?.amount === 'number' &&
					typeof l.unit?.currency === 'string',
			)
			.slice(0, 20)
			.map((l) => ({ ...l, quantity: Math.min(l.quantity, maxQuantity) }));
	} catch {
		return [];
	}
}
