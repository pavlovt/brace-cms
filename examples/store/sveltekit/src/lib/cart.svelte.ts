import { addToCart, cartCount, cartKey, cartTotal, parseCart, setQuantity, type Cart, type CartLine } from '@store/shared';

// the cart is kept in the browser; this makes it reactive and writes it back on every change. The layout loads it once
// the page is in the browser, so what the server rendered and what the browser first draws are the same.
class CartState {
	lines = $state<Cart>([]);
	count = $derived(cartCount(this.lines));
	total = $derived(cartTotal(this.lines));

	load() {
		this.lines = parseCart(localStorage.getItem(cartKey));
	}
	private save() {
		localStorage.setItem(cartKey, JSON.stringify(this.lines));
	}
	add(line: Omit<CartLine, 'quantity'>, quantity = 1) {
		this.lines = addToCart(this.lines, line, quantity);
		this.save();
	}
	set(line: { product: string; variant?: string }, quantity: number) {
		this.lines = setQuantity(this.lines, line, quantity);
		this.save();
	}
	clear() {
		this.lines = [];
		this.save();
	}
}

export const cart = new CartState();
