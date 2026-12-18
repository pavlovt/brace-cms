'use client';
import { $effect } from '@re-runes/react';
import { cart } from '@/lib/cart.rune';

/** The payment is done (the order is made from Stripe's webhook, not from here): the cart has served its purpose. */
export function ClearCart() {
	$effect(() => cart.clear());
	return null;
}
