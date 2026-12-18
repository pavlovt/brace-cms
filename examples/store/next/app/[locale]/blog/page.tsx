import { href, messages } from '@store/shared';
import { Pagination } from '@/components/Pagination';
import { PostCard } from '@/components/PostCard';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { localeOf, metadataOf, pageNumber, sameIn, type Params, type Search } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('blog'), messages[locale].blog.title);
}

export default async function Blog({ params, searchParams }: Params & Search) {
	const locale = localeOf((await params).locale);
	const t = messages[locale];
	const posts = await api.posts(locale, { page: pageNumber((await searchParams).page), limit: 9 });
	return (
		<Shell locale={locale} alternates={sameIn('blog')} path="blog">
			<div className="page container">
				<h1>{t.blog.title}</h1>
				{posts.docs.length ? (
					<>
						<ul className="grid posts" data-testid="posts">
							{posts.docs.map((post) => (
								<PostCard key={post.id} post={post} locale={locale} />
							))}
						</ul>
						<Pagination
							locale={locale}
							page={posts.page}
							total={posts.total}
							limit={posts.limit}
							link={(n) => href(locale, 'blog') + (n > 1 ? `?page=${n}` : '')}
						/>
					</>
				) : (
					<p>{t.blog.none}</p>
				)}
			</div>
		</Shell>
	);
}
