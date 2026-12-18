<script setup lang="ts">
import { $derived } from '@re-runes/vue';
import { richTextHtml, type RichText } from '@store/shared';

const props = defineProps<{ value?: RichText }>();
// richTextHtml escapes every piece of text and knows only a few tags, so this is safe to put in the page
const html = $derived(richTextHtml(props.value));
</script>

<template lang="braceml">
	.prose v-html="html"
</template>
