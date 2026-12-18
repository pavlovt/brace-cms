<script lang="ts">
	import { formatMoney, href, mediaUrl, messages, priceRange, fill } from '@store/shared';
	import AddToCart from '#lib/components/AddToCart.svelte';
	import PostCard from '#lib/components/PostCard.svelte';
	import Prose from '#lib/components/Prose.svelte';
	import Seo from '#lib/components/Seo.svelte';
	import { cmsUrl } from '#lib/cms.js';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);
	const product = $derived(data.product);
	const range = $derived(priceRange(product));
	const image = $derived(mediaUrl(cmsUrl(), product.image));
</script>

<Seo
	title={product.seoTitle || product.title}
	description={product.seoDescription || product.summary}
	siteName={data.settings.siteName}
	{locale}
	alternates={data.alternates ?? undefined}
/>

<div class="page container">
	<nav class="breadcrumb" aria-label="Breadcrumb"><a href={href(locale, 'shop')}>{t.shop.back}</a></nav>
	<div class="product">
		{#if image}<img class="product__image" src={image} alt={product.title} width="800" height="800" />{/if}
		<div>
			<h1>{product.title}</h1>
			{#if product.category}<p class="card__meta">{product.category.name}</p>{/if}
			<p class="product__price" data-testid="price">
				{range.varies ? fill(t.shop.from, { price: formatMoney(range.from, locale) }) : formatMoney(range.from, locale)}
			</p>
			<p class="lead">{product.summary}</p>
			<AddToCart {product} {locale} />
			<Prose value={product.description} />
		</div>
	</div>

	{#if data.posts.length}
		<section class="section">
			<h2>{t.shop.related}</h2>
			<ul class="grid posts" data-testid="posts">
				{#each data.posts as post (post.id)}
					<PostCard {post} {locale} />
				{/each}
			</ul>
		</section>
	{/if}
</div>
