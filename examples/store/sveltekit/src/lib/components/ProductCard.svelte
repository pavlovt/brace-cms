<script lang="ts">
	import { formatMoney, fill, href, mediaUrl, messages, priceRange, soldOut, type Locale, type Product } from '@store/shared';
	import { cmsUrl } from '#lib/cms.js';

	let { product, locale }: { product: Product; locale: Locale } = $props();
	const t = $derived(messages[locale]);
	const range = $derived(priceRange(product));
	const image = $derived(mediaUrl(cmsUrl(), product.image));
</script>

<li class="card">
	{#if image}<img class="card__image" src={image} alt="" loading="lazy" width="400" height="300" />{/if}
	<div class="card__body">
		{#if product.category}<span class="card__meta">{product.category.name}</span>{/if}
		<h3 class="card__title"><a href={href(locale, 'shop', product.slug)}>{product.title}</a></h3>
		<p class="card__meta">{product.summary}</p>
		<p class="price">
			{range.varies ? fill(t.shop.from, { price: formatMoney(range.from, locale) }) : formatMoney(range.from, locale)}
			{#if soldOut(product)}<span class="tag tag--out">{t.shop.soldOut}</span>{/if}
		</p>
	</div>
</li>
