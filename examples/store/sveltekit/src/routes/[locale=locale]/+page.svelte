<script lang="ts">
	import { href, messages } from '@store/shared';
	import PostCard from '#lib/components/PostCard.svelte';
	import ProductCard from '#lib/components/ProductCard.svelte';
	import Seo from '#lib/components/Seo.svelte';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);
</script>

<Seo title={data.settings.tagline} description={data.settings.tagline} siteName={data.settings.siteName} {locale} />

<section class="hero">
	<div class="container">
		<h1>{data.settings.tagline}</h1>
		<p>{data.settings.shippingNote}</p>
		<a class="btn" href={href(locale, 'shop')}>{t.home.shopAll}</a>
	</div>
</section>

<section class="section container">
	<div class="section__head">
		<h2>{t.home.featured}</h2>
		<a href={href(locale, 'shop')}>{t.home.shopAll}</a>
	</div>
	<ul class="grid" data-testid="products">
		{#each data.featured as product (product.id)}
			<ProductCard {product} {locale} />
		{/each}
	</ul>
</section>

<section class="section container">
	<div class="section__head">
		<h2>{t.home.latest}</h2>
		<a href={href(locale, 'blog')}>{t.home.readAll}</a>
	</div>
	<ul class="grid posts" data-testid="posts">
		{#each data.posts as post (post.id)}
			<PostCard {post} {locale} />
		{/each}
	</ul>
</section>
