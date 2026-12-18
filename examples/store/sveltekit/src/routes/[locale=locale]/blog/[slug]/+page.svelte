<script lang="ts">
	import { fill, formatDate, href, mediaUrl, messages } from '@store/shared';
	import ProductCard from '#lib/components/ProductCard.svelte';
	import Prose from '#lib/components/Prose.svelte';
	import Seo from '#lib/components/Seo.svelte';
	import { cmsUrl } from '#lib/cms.js';

	let { data } = $props();
	const locale = $derived(data.locale);
	const t = $derived(messages[locale]);
	const post = $derived(data.post);
	const cover = $derived(mediaUrl(cmsUrl(), post.cover));
</script>

<Seo
	title={post.seoTitle || post.title}
	description={post.seoDescription || post.excerpt}
	siteName={data.settings.siteName}
	{locale}
	alternates={data.alternates ?? undefined}
/>

<article class="page container narrow">
	<nav class="breadcrumb" aria-label="Breadcrumb"><a href={href(locale, 'blog')}>{t.blog.back}</a></nav>
	<h1>{post.title}</h1>
	<p class="post__meta">
		{#if post.author}{fill(t.blog.by, { name: post.author.name })} · {/if}
		{#if post.publishedOn}{formatDate(post.publishedOn, locale)}{/if}
	</p>
	{#if cover}<img class="post__cover" src={cover} alt="" width="1200" height="630" />{/if}
	<Prose value={post.body} />
</article>

{#if post.products?.length}
	<section class="section container">
		<h2>{t.blog.products}</h2>
		<ul class="grid" data-testid="products">
			{#each post.products as product (product.id)}
				<ProductCard {product} {locale} />
			{/each}
		</ul>
	</section>
{/if}
