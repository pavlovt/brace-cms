'use client';
import { cartCount } from '@store/shared';
import { useCart } from '@/lib/cart';

export function CartLink() {
	const count = cartCount(useCart());
	return count > 0 ? (
		<span className="badge" data-testid="cart-count">
			{count}
		</span>
	) : null;
}
