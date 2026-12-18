import { computed, Injectable, signal } from '@angular/core';
import { addToCart, cartCount, cartKey, cartTotal, parseCart, setQuantity, type Cart, type CartLine } from '@store/shared';

/**
 * The cart lives in localStorage and in this signal. The server renders it empty and the browser loads it once the
 * page is drawn, so what the server sent and what the browser first draws are the same.
 */
@Injectable({ providedIn: 'root' })
export class CartService {
	readonly lines = signal<Cart>([]);
	readonly count = computed(() => cartCount(this.lines()));
	readonly total = computed(() => cartTotal(this.lines()));

	load() {
		this.lines.set(parseCart(localStorage.getItem(cartKey)));
	}
	add(line: Omit<CartLine, 'quantity'>, quantity = 1) {
		this.lines.update((lines) => addToCart(lines, line, quantity));
		this.save();
	}
	set(line: { product: string; variant?: string }, quantity: number) {
		this.lines.update((lines) => setQuantity(lines, line, quantity));
		this.save();
	}
	clear() {
		this.lines.set([]);
		this.save();
	}
	private save() {
		localStorage.setItem(cartKey, JSON.stringify(this.lines()));
	}
}
