<script lang="ts">
	import { page } from '$app/state';
	import { messages } from '@store/shared';

	const t = messages.en;
</script>

<main class="page container">
	<h1>{page.status === 404 ? t.notFound.title : t.error.title}</h1>
	<p>{page.status === 404 ? t.notFound.text : t.error.text}</p>
	<p><a class="btn" href="/">{t.notFound.home}</a></p>
</main>
