<script setup lang="ts">
import { href, messages } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const { data } = await useAsyncData(`blog:${route.fullPath}`, async () => {
	const n = Number(route.query.page);
	const page = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
	const api = useCms();
	const [posts, settings] = await Promise.all([api.posts(locale, { page, limit: 9 }), api.settings(locale)]);
	return { posts, settings };
});
const { posts, settings } = data.value!;
useSeo({ locale, siteName: settings.siteName, alternates: sameIn('blog'), title: t.blog.title });
</script>

<template>
	<SiteShell :locale="locale" :alternates="sameIn('blog')" path="blog">
		<div class="page container">
			<h1>{{ t.blog.title }}</h1>
			<template v-if="posts.docs.length">
				<ul class="grid posts" data-testid="posts">
					<PostCard v-for="post in posts.docs" :key="post.id" :post="post" :locale="locale" />
				</ul>
				<PagerLinks :locale="locale" :page="posts.page" :total="posts.total" :limit="posts.limit" :link="(n: number) => href(locale, 'blog') + (n > 1 ? `?page=${n}` : '')" />
			</template>
			<p v-else>{{ t.blog.none }}</p>
		</div>
	</SiteShell>
</template>
