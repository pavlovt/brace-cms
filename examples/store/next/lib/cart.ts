'use client';
import { useSyncExternalStore } from 'react';
import { addToCart, cartKey, parseCart, setQuantity, type Cart, type CartLine } from '@store/shared';

// The cart lives in localStorage. React reads it with useSyncExternalStore, so the server's render (no cart) and the
// browser's first render agree, and every component that shows the cart updates when it changes.
const listeners = new Set<() => void>();
const empty: Cart = [];
let cached: { raw: string | null; cart: Cart } = { raw: null, cart: empty };

const read = (): Cart => {
	const raw = localStorage.getItem(cartKey);
	if (raw !== cached.raw) cached = { raw, cart: parseCart(raw) };
	return cached.cart;
};
const write = (cart: Cart) => {
	localStorage.setItem(cartKey, JSON.stringify(cart));
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	const onStorage = (e: StorageEvent) => e.key === cartKey && listener();
	addEventListener('storage', onStorage);
	return () => {
		listeners.delete(listener);
		removeEventListener('storage', onStorage);
	};
};

export const useCart = (): Cart => useSyncExternalStore(subscribe, read, () => empty);

export const cartActions = {
	add: (line: Omit<CartLine, 'quantity'>, quantity = 1) => write(addToCart(read(), line, quantity)),
	set: (line: { product: string; variant?: string }, quantity: number) => write(setQuantity(read(), line, quantity)),
	clear: () => write([]),
};
