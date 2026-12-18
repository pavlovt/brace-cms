<template>
	<!-- a page is drawn again for each address, but not for another query: the shop and the blog follow it -->
	<NuxtPage :page-key="(route) => route.path" />
</template>
