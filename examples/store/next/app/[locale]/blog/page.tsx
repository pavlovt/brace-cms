import { resource } from '@re-runes/react/reactivity';
import { messages } from '@store/shared';
import { BlogList } from '@/components/BlogList';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { readBlog } from '@/lib/lists';
import { first, localeOf, metadataOf, type Params, sameIn, type Search } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('blog'), messages[locale].blog.title);
}

export default async function Blog({ params, searchParams }: Params & Search) {
	const locale = localeOf((await params).locale);
	const query = await searchParams;
	const t = messages[locale];
	const page = readBlog((name) => first(query[name]));

	// The resource is made for this request: the list is fetched here and sent to the browser with the page.
	const posts = resource(
		() => page,
		(n) => api.posts(locale, { page: n, limit: 9 }),
	);
	await posts.load();

	return (
		<Shell locale={locale} alternates={sameIn('blog')} path="blog">
			<div className="page container">
				<h1>{t.blog.title}</h1>
				<BlogList locale={locale} initial={page} hydrate={posts.dehydrate()} />
			</div>
		</Shell>
	);
}
