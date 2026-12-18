import { fill, formatMoney, href, mediaUrl, messages, priceRange } from '@store/shared';
import { notFound } from 'next/navigation';
import { AddToCart } from '@/components/AddToCart';
import { PostCard } from '@/components/PostCard';
import { Prose } from '@/components/Prose';
import { Shell } from '@/components/Shell';
import { api, publicCms } from '@/lib/cms';
import { localeOf, metadataOf, type Alternates, type Params } from '@/lib/page';

type Props = Params<{ slug: string }>;

async function load({ params }: Props) {
	const { locale: raw, slug } = await params;
	const locale = localeOf(raw);
	const product = await api.product(locale, slug);
	if (!product) notFound();
	const [slugs, posts] = await Promise.all([api.productSlugs(product.id), api.postsAbout(locale, product.id)]);
	const alternates: Alternates = slugs
		? { en: `/en/shop/${slugs.en}`, es: `/es/shop/${slugs.es}` }
		: { en: `/en/shop/${slug}`, es: `/es/shop/${slug}` };
	return { locale, product, posts, alternates };
}

export async function generateMetadata(props: Props) {
	const { locale, product, alternates } = await load(props);
	return metadataOf(locale, alternates, product.seoTitle || product.title, product.seoDescription || product.summary);
}

export default async function ProductPage(props: Props) {
	const { locale, product, posts, alternates } = await load(props);
	const t = messages[locale];
	const range = priceRange(product);
	const price = formatMoney(range.from, locale);
	const image = mediaUrl(publicCms, product.image);
	return (
		<Shell locale={locale} alternates={alternates} path="shop">
			<div className="page container">
				<nav className="breadcrumb" aria-label="Breadcrumb">
					<a href={href(locale, 'shop')}>{t.shop.back}</a>
				</nav>
				<div className="product">
					{image && <img className="product__image" src={image} alt={product.title} width={800} height={800} />}
					<div>
						<h1>{product.title}</h1>
						{product.category && <p className="card__meta">{product.category.name}</p>}
						<p className="product__price" data-testid="price">
							{range.varies ? fill(t.shop.from, { price }) : price}
						</p>
						<p className="lead">{product.summary}</p>
						<AddToCart product={product} locale={locale} />
						<Prose value={product.description} />
					</div>
				</div>
				{posts.length > 0 && (
					<section className="section">
						<h2>{t.shop.related}</h2>
						<ul className="grid posts" data-testid="posts">
							{posts.map((post) => (
								<PostCard key={post.id} post={post} locale={locale} />
							))}
						</ul>
					</section>
				)}
			</div>
		</Shell>
	);
}
