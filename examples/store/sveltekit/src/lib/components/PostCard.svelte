<script lang="ts">
	import { formatDate, href, mediaUrl, messages, type Locale, type Post } from '@store/shared';
	import { cmsUrl } from '#lib/cms.js';

	let { post, locale }: { post: Post; locale: Locale } = $props();
	const t = $derived(messages[locale]);
	const image = $derived(mediaUrl(cmsUrl(), post.cover));
</script>

<li class="card">
	{#if image}<img class="card__image" src={image} alt="" loading="lazy" width="400" height="210" />{/if}
	<div class="card__body">
		{#if post.publishedOn}<span class="card__meta">{formatDate(post.publishedOn, locale)}</span>{/if}
		<h3 class="card__title"><a href={href(locale, 'blog', post.slug)}>{post.title}</a></h3>
		<p>{post.excerpt}</p>
		<span class="card__meta">{t.blog.more}</span>
	</div>
</li>
