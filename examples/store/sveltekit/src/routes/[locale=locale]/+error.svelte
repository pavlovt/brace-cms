<script lang="ts">
	import { page } from '$app/state';
	import { href, messages, type Locale } from '@store/shared';

	const locale = $derived(page.params.locale as Locale);
	const t = $derived(messages[locale]);
</script>

<div class="page container">
	<h1>{page.status === 404 ? t.notFound.title : t.error.title}</h1>
	<p>{page.status === 404 ? t.notFound.text : t.error.text}</p>
	<p><a class="btn" href={href(locale)}>{t.notFound.home}</a></p>
</div>
