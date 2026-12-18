import { persisted } from '@re-runes/react/reactivity';
import { addToCart, type Cart, type CartLine, cartKey, parseCart, setQuantity } from '@store/shared';

// The cart is kept in localStorage. The server renders it empty, and the browser reads it right after React has taken
// the page over, so what the server sent and what the browser first draws are the same. Components that read it
// follow it, and so do other tabs. Only client components import this file.
const stored = persisted<Cart>(cartKey, [], { deserialize: (text) => parseCart(text) });

export const cart = {
	get lines(): Cart {
		return stored.current;
	},
	add(line: Omit<CartLine, 'quantity'>, quantity = 1) {
		stored.current = addToCart(stored.current, line, quantity);
	},
	set(line: { product: string; variant?: string }, quantity: number) {
		stored.current = setQuantity(stored.current, line, quantity);
	},
	clear() {
		stored.current = [];
	},
};
