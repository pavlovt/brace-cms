<script lang="ts">
	import { page } from '$app/state';
	import { messages } from '@store/shared';

	const t = messages.en;
</script>

<template lang="braceml">
  main class="page container" {
    h1 '{page.status === 404 ? t.notFound.title : t.error.title}'
    p '{page.status === 404 ? t.notFound.text : t.error.text}'
    p {
      a class="btn" href="/" '{t.notFound.home}'
    }
  }
</template>
