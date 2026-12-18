import { addToCart, cartKey, parseCart, setQuantity, type Cart, type CartLine } from '@store/shared';

/**
 * The cart lives in localStorage and in this state. The server renders it empty, and the browser loads it once the page
 * is mounted, so what the server sent and what the browser first draws are the same.
 */
export const useCart = () => {
	const lines = useState<Cart>('cart', () => []);
	const save = () => localStorage.setItem(cartKey, JSON.stringify(lines.value));
	return {
		lines,
		load: () => {
			lines.value = parseCart(localStorage.getItem(cartKey));
		},
		add: (line: Omit<CartLine, 'quantity'>, quantity = 1) => {
			lines.value = addToCart(lines.value, line, quantity);
			save();
		},
		set: (line: { product: string; variant?: string }, quantity: number) => {
			lines.value = setQuantity(lines.value, line, quantity);
			save();
		},
		clear: () => {
			lines.value = [];
			save();
		},
	};
};
