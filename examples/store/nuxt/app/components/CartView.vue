<script setup lang="ts">
import { cartTotal, checkoutError, checkoutItems, createApi, formatMoney, href, messages, type Locale } from '@store/shared';

const props = defineProps<{ locale: Locale }>();
const t = computed(() => messages[props.locale]);
const cart = useCart();
const email = ref('');
const busy = ref(false);
const problem = ref('');

function quantityTyped(line: { product: string; variant?: string }, event: Event) {
	// while typing, only a number that makes sense counts: an empty box is not "remove"
	const n = (event.target as HTMLInputElement).valueAsNumber;
	if (n >= 1) cart.set(line, n);
}

async function pay() {
	busy.value = true;
	problem.value = '';
	try {
		// the CMS reads every price again; the cart sends only what and how many
		const { url } = await createApi(usePublicCms()).checkout(checkoutItems(cart.lines.value), props.locale, email.value.trim() || undefined);
		location.href = url;
	} catch (e) {
		problem.value = t.value.cart.errors[checkoutError(e)];
		busy.value = false;
	}
}
</script>

<template>
	<template v-if="cart.lines.value.length === 0">
		<p>{{ t.cart.empty }}</p>
		<p><NuxtLink class="btn" :to="href(locale, 'shop')">{{ t.cart.continue }}</NuxtLink></p>
	</template>
	<form v-else @submit.prevent="pay">
		<table class="cart">
			<thead>
				<tr><th>{{ t.cart.product }}</th><th>{{ t.cart.price }}</th><th>{{ t.cart.quantity }}</th><th></th></tr>
			</thead>
			<tbody>
				<tr v-for="line in cart.lines.value" :key="line.product + (line.variant ?? '')">
					<td>
						<div class="cart__item">
							<img v-if="line.image" :src="line.image" alt="" width="64" height="64" />
							<span>
								<NuxtLink :to="href(locale, 'shop', line.slug)">{{ line.title }}</NuxtLink>
								<template v-if="line.variant"><br /><span class="card__meta">{{ line.variant }}</span></template>
							</span>
						</div>
					</td>
					<td class="price">{{ formatMoney(line.unit, locale) }}</td>
					<td>
						<input
							type="number"
							min="1"
							max="99"
							:aria-label="t.cart.quantity"
							:value="line.quantity"
							@input="quantityTyped(line, $event)"
							@blur="($event.target as HTMLInputElement).value = String(line.quantity)"
						/>
					</td>
					<td><button class="btn btn--ghost btn--small" type="button" @click="cart.set(line, 0)">{{ t.cart.remove }}</button></td>
				</tr>
			</tbody>
		</table>
		<p class="cart__total">{{ t.cart.total }}: <span data-testid="cart-total">{{ formatMoney(cartTotal(cart.lines.value), locale) }}</span></p>
		<div class="cart__actions">
			<div class="field">
				<label for="email">{{ t.cart.email }}</label>
				<input id="email" v-model="email" type="email" autocomplete="email" />
				<span class="card__meta">{{ t.cart.note }}</span>
			</div>
			<button class="btn" type="submit" :disabled="busy">{{ busy ? t.cart.working : t.cart.checkout }}</button>
		</div>
		<p v-if="problem" class="notice notice--error" role="alert">{{ problem }}</p>
	</form>
</template>
