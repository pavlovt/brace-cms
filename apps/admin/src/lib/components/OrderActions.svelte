<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { toast } from 'svelte-sonner';
	import { formatMoney, formatMoneyInput, parseMoneyInput, type Money } from '@brace-cms/schema';
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogCancel,
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	type Order = { state: string | null; total: Money | null; refunded: Money | null; payment: boolean; manage: boolean };

	/**
	 * An order of the shop: its state and what has been refunded, a refund through Stripe and cancelling it (the stock
	 * goes back, no money). Each asks first, and only of a form whose edits are stored: the order is reloaded after.
	 */
	let {
		order,
		canSave,
		etag,
		settled,
		unsaved,
		ondone,
	}: {
		order: Order;
		/** The user may change this entry, by the role and the collection's rules. */
		canSave: boolean;
		/** The version of the entry the page shows: the action is refused when it has changed since. */
		etag: string;
		/** Resolves once the saves the page has on its way are done, so `etag` is the version they made. */
		settled: () => Promise<unknown>;
		/** Whether the form holds edits that are not stored. */
		unsaved: () => boolean;
		/** Called once the order has changed, before the page loads it again. */
		ondone: () => void;
	} = $props();

	const locale = getLocale();
	let currency = $derived(order.total?.currency ?? order.refunded?.currency ?? '');
	let total = $derived(order.total?.amount ?? 0);
	let refunded = $derived(order.refunded && order.refunded.currency === currency ? order.refunded.amount : 0);
	let remaining = $derived(Math.max(0, total - refunded));
	let allowed = $derived(order.manage && canSave);
	let canRefund = $derived(
		allowed && order.payment && remaining > 0 && ['paid', 'fulfilled', 'cancelled'].includes(order.state ?? ''),
	);
	let canCancel = $derived(allowed && order.state === 'paid');
	// why there is nothing to refund, or how much there is
	let refundHint = $derived(
		!allowed
			? ''
			: !order.payment
				? m.order_no_payment()
				: remaining <= 0
					? m.order_nothing_to_refund()
					: canRefund
						? m.order_refund_hint({ amount: money(remaining) })
						: m.order_wrong_state(),
	);

	const stateText = (state: string | null) =>
		state === 'paid'
			? m.order_state_paid()
			: state === 'fulfilled'
				? m.order_state_fulfilled()
				: state === 'refunded'
					? m.order_state_refunded()
					: state === 'cancelled'
						? m.order_state_cancelled()
						: (state ?? '—');
	const money = (amount: number) => (currency ? formatMoney({ amount, currency }, locale) : String(amount));

	// the amount to refund, as typed; the rest of what was paid until the user changes it
	let amountText = $state('');
	let shownFor = '';
	$effect.pre(() => {
		const key = `${currency}:${remaining}`;
		if (key === shownFor) return;
		shownFor = key;
		amountText = currency && remaining ? formatMoneyInput(remaining, currency, locale) : '';
	});
	let amount = $derived(currency ? parseMoneyInput(amountText.trim(), currency, locale) : null);
	let amountError = $derived(
		amountText.trim() === '' || amount === null || amount < 1
			? m.money_invalid({ example: formatMoneyInput(1250, currency || 'EUR', locale) })
			: amount > remaining
				? m.order_amount_too_large()
				: '',
	);

	let asking = $state<'refund' | 'cancel' | null>(null);
	let busy = $state(false);
	// what the last action did, read out by screen readers
	let status = $state('');

	/** Opens the question, once the page's own saves are in and nothing typed is left unstored. */
	async function ask(what: 'refund' | 'cancel') {
		status = '';
		await settled();
		if (unsaved()) {
			status = m.order_save_first();
			toast.error(m.order_save_first());
			return;
		}
		if (what === 'refund' && amountError) {
			status = amountError;
			return;
		}
		asking = what;
	}

	/** Sends the action from the version the page's saves made, and says how it went. */
	const submit =
		(what: 'refund' | 'cancel'): SubmitFunction =>
		async ({ formData }) => {
			busy = true;
			await settled();
			formData.set('_version', etag);
			const given = money(amount ?? 0);
			return async ({ result, update }) => {
				busy = false;
				asking = null;
				if (result.type === 'success') {
					const done = result.data?.orderDone;
					status =
						done === 'refund_pending'
							? m.order_refund_pending({ amount: given })
							: done === 'cancel_no_stock'
								? m.order_cancel_done_no_stock()
								: what === 'refund'
									? m.order_refund_done({ amount: given })
									: m.order_cancel_done();
					toast.success(status);
					ondone();
				} else if (result.type === 'failure') {
					status = String(result.data?.orderError ?? m.request_failed());
					toast.error(status);
				} else {
					// an error page, or the login page of an ended session, would take the form's edits with it
					status = m.request_failed();
					toast.error(status);
					return;
				}
				await update({ reset: false });
			};
		};
</script>

<template lang="braceml">
	section class="mt-8 max-w-3xl rounded-md border p-4" aria-labelledby="order-heading" {
		h2 id="order-heading" class="text-sm font-medium" '{m.order_title()}'
		dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" {
			dt class="text-muted-foreground" '{m.order_state()}'
			dd data-testid="order-state" '{stateText(order.state)}'
			dt class="text-muted-foreground" '{m.order_paid()}'
			dd class="tabular-nums" '{order.total ? money(total) : "—"}'
			dt class="text-muted-foreground" '{m.order_refunded_label()}'
			dd class="tabular-nums" '{m.order_refunded_of({ refunded: money(refunded), total: money(total) })}'
		}

		if !allowed {
			p class="mt-3 text-sm text-muted-foreground" '{m.order_admins_only()}'
		}

		div class="mt-4 flex flex-wrap items-end gap-2" {
			div class="grid gap-1" {
				Label for="order-refund-amount" class="text-xs" '{m.order_refund_amount({ currency })}'
				Input(
					id="order-refund-amount"
					type=text
					inputmode=decimal
					autocomplete=off
					dir=ltr
					bind:value={amountText}
					disabled={!canRefund || busy}
					class="w-40 text-start tabular-nums"
					aria-invalid={canRefund && amountError ? true : undefined}
					aria-describedby="order-refund-hint"
				)
			}
			Button type=button variant=outline disabled={!canRefund || busy} onclick={() => ask('refund')} '{m.order_refund()}'
			Button type=button variant=outline class="ms-auto text-destructive" disabled={!canCancel || busy} onclick={() => ask('cancel')} '{m.order_cancel()}'
		}
		p id="order-refund-hint" class="mt-2 text-xs text-muted-foreground" '{refundHint}'
		if canCancel {
			p class="mt-1 text-xs text-muted-foreground" '{m.order_cancel_hint()}'
		}
		p class="mt-2 min-h-5 text-sm" role=status aria-live=polite '{status}'
	}

	AlertDialog open={asking === 'refund'} onOpenChange={(open) => { if (!open) asking = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.order_refund_title()}'
				AlertDialogDescription '{m.order_refund_confirm({ amount: money(amount ?? 0) })}'
			}
			form(
				method=POST
				action="?/refund"
				use:enhance={submit('refund')}
			) {
				input type=hidden name=_version value={etag}
				input type=hidden name=amount value={amount ?? ''}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.cancel()}'
					Button type=submit variant=destructive disabled={busy} '{m.order_refund_submit({ amount: money(amount ?? 0) })}'
				}
			}
		}
	}

	AlertDialog open={asking === 'cancel'} onOpenChange={(open) => { if (!open) asking = null; }} {
		AlertDialogContent {
			AlertDialogHeader {
				AlertDialogTitle '{m.order_cancel_title()}'
				AlertDialogDescription '{m.order_cancel_confirm()}'
			}
			form(
				method=POST
				action="?/cancelOrder"
				use:enhance={submit('cancel')}
			) {
				input type=hidden name=_version value={etag}
				AlertDialogFooter {
					AlertDialogCancel type=button '{m.order_keep()}'
					Button type=submit variant=destructive disabled={busy} '{m.order_cancel_submit()}'
				}
			}
		}
	}
</template>
