<script lang="ts">
	import { fill, href, messages } from '@store/shared';
	import PostCard from '#lib/components/PostCard.svelte';
	import ProductCard from '#lib/components/ProductCard.svelte';
	import Seo from '#lib/components/Seo.svelte';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);
	const found = $derived(data.results.products.length + data.results.posts.length);
</script>

<Seo title={t.search.title} siteName={data.settings.siteName} {locale} />

<div class="page container">
	<h1>{t.search.title}</h1>
	<form class="search" method="get" action={href(locale, 'search')} role="search">
		<label class="visually-hidden" for="q">{t.search.label}</label>
		<input id="q" name="q" type="search" value={data.q} placeholder={t.search.placeholder} />
		<button class="btn" type="submit">{t.search.button}</button>
	</form>

	{#if data.q}
		{#if found === 0}
			<p class="notice">{fill(t.search.none, { q: data.q })}</p>
		{:else}
			<p class="lead">{fill(t.search.results, { n: found, q: data.q })}</p>
			{#if data.results.products.length}
				<h2>{t.search.products}</h2>
				<ul class="grid" data-testid="products">
					{#each data.results.products as product (product.id)}<ProductCard {product} {locale} />{/each}
				</ul>
			{/if}
			{#if data.results.posts.length}
				<h2>{t.search.posts}</h2>
				<ul class="grid posts" data-testid="posts">
					{#each data.results.posts as post (post.id)}<PostCard {post} {locale} />{/each}
				</ul>
			{/if}
		{/if}
	{/if}
</div>
