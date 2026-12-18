<script setup lang="ts">
import { $effect, $state } from '@re-runes/vue';
import { resource, type ResourceDehydrated } from '@re-runes/vue/reactivity';
import { href, type List, messages, type Post } from '@store/shared';

const route = useRoute();
const locale = useLocale();
const t = messages[locale];
const api = useCms();
const { data } = await useAsyncData(`blog-head:${locale}`, () => api.settings(locale));
const settings = data.value!;

const pageOf = (value: unknown) => {
	const n = Number(Array.isArray(value) ? value[0] : value);
	return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
};
// the address is followed, and the list of each page is the resource's
const view = $state({ page: pageOf(route.query.page) });
$effect(() => {
	if (route.path === href(locale, 'blog')) view.page = pageOf(route.query.page);
});

const carried = useState<ResourceDehydrated<List<Post>> | undefined>(`blog-list:${locale}`, () => undefined);
const hydrate = carried.value;
carried.value = undefined;
const posts = resource(
	() => view.page,
	(page) => api.posts(locale, { page, limit: 9 }),
	{ hydrate, keepPrevious: true, staleTime: 60_000, name: 'posts' },
);
if (import.meta.server) {
	await posts.load();
	carried.value = posts.dehydrate();
}
useSeo({ locale, siteName: settings.siteName, alternates: sameIn('blog'), title: t.blog.title });
</script>

<template lang="braceml">
	SiteShell locale={locale} alternates={sameIn('blog')} path=blog {
		.page.container {
			h1 '{t.blog.title}'
			if posts.current?.docs.length {
				ul.grid.posts data-testid=posts {
					each posts.current.docs as post (post.id) {
						PostCard post={post} locale={locale}
					}
				}
				PagerLinks locale={locale} page={posts.current.page} total={posts.current.total} limit={posts.current.limit} link={(n) => href(locale, 'blog') + (n > 1 ? '?page=' + n : '')}
			} else if posts.current {
				p '{t.blog.none}'
			}
		}
	}
</template>
