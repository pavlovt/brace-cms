import { formatDate, href, mediaUrl, messages, type Locale, type Post } from '@store/shared';
import { publicCms } from '@/lib/cms';

export function PostCard({ post, locale }: { post: Post; locale: Locale }) {
	const image = mediaUrl(publicCms, post.cover);
	return (
		<li className="card">
			{image && <img className="card__image" src={image} alt="" loading="lazy" width={400} height={210} />}
			<div className="card__body">
				{post.publishedOn && <span className="card__meta">{formatDate(post.publishedOn, locale)}</span>}
				<h3 className="card__title">
					<a href={href(locale, 'blog', post.slug)}>{post.title}</a>
				</h3>
				<p>{post.excerpt}</p>
				<span className="card__meta">{messages[locale].blog.more}</span>
			</div>
		</li>
	);
}
