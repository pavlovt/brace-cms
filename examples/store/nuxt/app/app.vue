<template>
	<!-- a page is drawn again for each address, so nothing of the page before is left over -->
	<NuxtPage :page-key="(route) => route.fullPath" />
</template>
