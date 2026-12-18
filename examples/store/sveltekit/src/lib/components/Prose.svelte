<script lang="ts">
	import { richTextHtml, type RichText } from '@store/shared';

	let { value }: { value?: RichText } = $props();
</script>

<template lang="braceml">
  /* richTextHtml escapes every piece of text and knows only a few tags, so this is safe to put in the page */
  div class="prose" {
    @html richTextHtml(value)
  }
</template>
