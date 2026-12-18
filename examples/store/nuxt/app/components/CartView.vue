<script setup lang="ts">
import { $derived, $state } from '@re-runes/vue';
import { cartTotal, checkoutError, checkoutItems, createApi, formatMoney, href, messages, type Locale } from '@store/shared';
import { cart } from '~/lib/cart.rune';

const props = defineProps<{ locale: Locale }>();
const t = $derived(messages[props.locale]);
const total = $derived(formatMoney(cartTotal(cart.lines), props.locale));
let email = $state('');
let busy = $state(false);
let problem = $state('');

function quantityTyped(line: { product: string; variant?: string }, event: Event) {
	// while typing, only a number that makes sense counts: an empty box is not "remove"
	const n = (event.target as HTMLInputElement).valueAsNumber;
	if (n >= 1) cart.set(line, n);
}

async function pay(event: Event) {
	event.preventDefault();
	busy = true;
	problem = '';
	try {
		// the CMS reads every price again; the cart sends only what and how many
		const { url } = await createApi(usePublicCms()).checkout(checkoutItems(cart.lines), props.locale, email.trim() || undefined);
		location.href = url;
	} catch (e) {
		problem = t.cart.errors[checkoutError(e)];
		busy = false;
	}
}
</script>

<template lang="braceml">
	if cart.lines.length === 0 {
		p '{t.cart.empty}'
		p > NuxtLink.btn to={href(locale, 'shop')} '{t.cart.continue}'
	} else {
		form onsubmit={pay} {
			table.cart {
				thead > tr {
					th '{t.cart.product}'
					th '{t.cart.price}'
					th '{t.cart.quantity}'
					th
				}
				tbody {
					each cart.lines as line (line.product + (line.variant ?? ''))  {
						tr {
							td > .cart__item {
								if line.image {
									img src={line.image} alt='' width=64 height=64
								}
								span {
									NuxtLink to={href(locale, 'shop', line.slug)} '{line.title}'
									if line.variant {
										br
										span.card__meta '{line.variant}'
									}
								}
							}
							td.price '{formatMoney(line.unit, locale)}'
							td > input type=number min=1 max=99 aria-label={t.cart.quantity} value={line.quantity} oninput={(e) => quantityTyped(line, e)} onblur={(e) => (e.target.value = String(line.quantity))}
							td > button.btn.btn--ghost.btn--small type=button onclick={() => cart.set(line, 0)} '{t.cart.remove}'
						}
					}
				}
			}
			p.cart__total {
				'{t.cart.total}: '
				span data-testid=cart-total '{total}'
			}
			.cart__actions {
				.field {
					label for=email '{t.cart.email}'
					input#email type=email autocomplete=email bind:value={email}
					span.card__meta '{t.cart.note}'
				}
				button.btn type=submit disabled={busy} '{busy ? t.cart.working : t.cart.checkout}'
			}
			if problem {
				p.notice.notice--error role=alert '{problem}'
			}
		}
	}
</template>
