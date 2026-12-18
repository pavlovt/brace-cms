'use client';
import { $effect, $state, useFactory } from '@re-runes/react';
import { type ResourceDehydrated, resource } from '@re-runes/react/reactivity';
import { createApi, href, type List, type Locale, messages, type Post } from '@store/shared';
import { publicCms } from '@/lib/cms';
import { readBlog } from '@/lib/lists';
import { Pagination } from './Pagination';
import { PostCard } from './PostCard';

/** The blog's list, followed through the address and kept per page, as the shop's is. */
export function BlogList({ locale, initial, hydrate }: { locale: Locale; initial: number; hydrate?: ResourceDehydrated<List<Post>> }) {
	const t = messages[locale];
	const view = $state({ page: initial });
	const posts = useFactory(() =>
		resource(
			() => view.page,
			(page) => createApi(publicCms).posts(locale, { page, limit: 9 }),
			{ hydrate, keepPrevious: true, staleTime: 60_000, name: 'posts' },
		),
	);

	// Back and Forward
	$effect(() => {
		const onPop = () => {
			const params = new URLSearchParams(location.search);
			view.page = readBlog((name) => params.get(name) ?? undefined);
		};
		addEventListener('popstate', onPop);
		return () => removeEventListener('popstate', onPop);
	});

	const link = (n: number) => href(locale, 'blog') + (n > 1 ? `?page=${n}` : '');
	const list = posts.current;
	if (!list) return null;
	if (!list.docs.length) return <p>{t.blog.none}</p>;
	return (
		<>
			<ul className="grid posts" data-testid="posts">
				{list.docs.map((post) => (
					<PostCard key={post.id} post={post} locale={locale} />
				))}
			</ul>
			<Pagination
				locale={locale}
				page={list.page}
				total={list.total}
				limit={list.limit}
				link={link}
				go={(n) => {
					history.pushState(null, '', link(n));
					view.page = n;
				}}
			/>
		</>
	);
}
