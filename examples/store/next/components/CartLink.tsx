'use client';
import { cartCount } from '@store/shared';
import { cart } from '@/lib/cart.rune';

export function CartLink() {
	const count = cartCount(cart.lines);
	return count > 0 ? (
		<span className="badge" data-testid="cart-count">
			{count}
		</span>
	) : null;
}
