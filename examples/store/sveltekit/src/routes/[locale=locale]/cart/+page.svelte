<script lang="ts">
	import { checkoutError, checkoutItems, formatMoney, href, messages } from '@store/shared';
	import Seo from '#lib/components/Seo.svelte';
	import { cart } from '#lib/cart.svelte.js';
	import { browserApi } from '#lib/cms.js';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);

	let email = $state('');
	let busy = $state(false);
	let problem = $state('');

	async function pay(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		problem = '';
		try {
			// the CMS reads every price again; the cart sends only what and how many
			const { url } = await browserApi().checkout(checkoutItems(cart.lines), locale, email.trim() || undefined);
			location.href = url;
		} catch (e) {
			problem = t.cart.errors[checkoutError(e)];
			busy = false;
		}
	}
</script>

<Seo title={t.cart.title} siteName={data.settings.siteName} {locale} />

<div class="page container">
	<h1>{t.cart.title}</h1>
	{#if cart.lines.length === 0}
		<p>{t.cart.empty}</p>
		<p><a class="btn" href={href(locale, 'shop')}>{t.cart.continue}</a></p>
	{:else}
		<form onsubmit={pay}>
			<table class="cart">
				<thead>
					<tr><th>{t.cart.product}</th><th>{t.cart.price}</th><th>{t.cart.quantity}</th><th></th></tr>
				</thead>
				<tbody>
					{#each cart.lines as line (line.product + (line.variant ?? ''))}
						<tr>
							<td>
								<div class="cart__item">
									{#if line.image}<img src={line.image} alt="" width="64" height="64" />{/if}
									<span><a href={href(locale, 'shop', line.slug)}>{line.title}</a>{#if line.variant}<br /><span class="card__meta">{line.variant}</span>{/if}</span>
								</div>
							</td>
							<td class="price">{formatMoney(line.unit, locale)}</td>
							<td>
								<input
									type="number"
									min="1"
									max="99"
									aria-label={t.cart.quantity}
									value={line.quantity}
									oninput={(e) => {
										// while typing, only a number that makes sense counts: an empty box is not "remove"
										const n = e.currentTarget.valueAsNumber;
										if (n >= 1) cart.set(line, n);
									}}
									onchange={(e) => {
										const n = e.currentTarget.valueAsNumber;
										if (n >= 1) cart.set(line, n);
										else e.currentTarget.value = String(line.quantity);
									}}
								/>
							</td>
							<td><button class="btn btn--ghost btn--small" type="button" onclick={() => cart.set(line, 0)}>{t.cart.remove}</button></td>
						</tr>
					{/each}
				</tbody>
			</table>
			<p class="cart__total">{t.cart.total}: <span data-testid="cart-total">{formatMoney(cart.total, locale)}</span></p>
			<div class="cart__actions">
				<div class="field">
					<label for="email">{t.cart.email}</label>
					<input id="email" type="email" autocomplete="email" bind:value={email} />
					<span class="card__meta">{t.cart.note}</span>
				</div>
				<button class="btn" type="submit" disabled={busy}>{busy ? t.cart.working : t.cart.checkout}</button>
			</div>
			{#if problem}<p class="notice notice--error" role="alert">{problem}</p>{/if}
		</form>
	{/if}
</div>
