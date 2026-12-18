'use client';
import { useEffect } from 'react';
import { cartActions } from '@/lib/cart';

/** The payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose. */
export function ClearCart() {
	useEffect(() => cartActions.clear(), []);
	return null;
}
