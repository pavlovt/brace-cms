<script setup lang="ts">
import { richTextHtml, type RichText } from '@store/shared';

defineProps<{ value?: RichText }>();
</script>

<template>
	<!-- richTextHtml escapes every piece of text and knows only a few tags, so this is safe to put in the page -->
	<div class="prose" v-html="richTextHtml(value)" />
</template>
