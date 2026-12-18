import { fill, formatDate, href, mediaUrl, messages } from '@store/shared';
import { notFound } from 'next/navigation';
import { ProductCard } from '@/components/ProductCard';
import { Prose } from '@/components/Prose';
import { Shell } from '@/components/Shell';
import { api, publicCms } from '@/lib/cms';
import { localeOf, metadataOf, type Alternates, type Params } from '@/lib/page';

type Props = Params<{ slug: string }>;

async function load({ params }: Props) {
	const { locale: raw, slug } = await params;
	const locale = localeOf(raw);
	const post = await api.post(locale, slug);
	if (!post) notFound();
	const slugs = await api.postSlugs(post.id);
	const alternates: Alternates = slugs
		? { en: `/en/blog/${slugs.en}`, es: `/es/blog/${slugs.es}` }
		: { en: `/en/blog/${slug}`, es: `/es/blog/${slug}` };
	return { locale, post, alternates };
}

export async function generateMetadata(props: Props) {
	const { locale, post, alternates } = await load(props);
	return metadataOf(locale, alternates, post.seoTitle || post.title, post.seoDescription || post.excerpt);
}

export default async function PostPage(props: Props) {
	const { locale, post, alternates } = await load(props);
	const t = messages[locale];
	const cover = mediaUrl(publicCms, post.cover);
	return (
		<Shell locale={locale} alternates={alternates} path="blog">
			<article className="page container narrow">
				<nav className="breadcrumb" aria-label="Breadcrumb">
					<a href={href(locale, 'blog')}>{t.blog.back}</a>
				</nav>
				<h1>{post.title}</h1>
				<p className="post__meta">
					{post.author && `${fill(t.blog.by, { name: post.author.name })} · `}
					{post.publishedOn && formatDate(post.publishedOn, locale)}
				</p>
				{cover && <img className="post__cover" src={cover} alt="" width={1200} height={630} />}
				<Prose value={post.body} />
			</article>
			{post.products && post.products.length > 0 && (
				<section className="section container">
					<h2>{t.blog.products}</h2>
					<ul className="grid" data-testid="products">
						{post.products.map((product) => (
							<ProductCard key={product.id} product={product} locale={locale} />
						))}
					</ul>
				</section>
			)}
		</Shell>
	);
}
