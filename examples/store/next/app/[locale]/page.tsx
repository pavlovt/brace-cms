import { href, messages } from '@store/shared';
import { PostCard } from '@/components/PostCard';
import { ProductCard } from '@/components/ProductCard';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { localeOf, metadataOf, sameIn, settingsOf, type Params } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	const { tagline } = await settingsOf(locale);
	return metadataOf(locale, sameIn(''), tagline, tagline);
}

export default async function Home({ params }: Params) {
	const locale = localeOf((await params).locale);
	const t = messages[locale];
	const [settings, featured, posts] = await Promise.all([
		settingsOf(locale),
		api.products(locale, { featured: true, limit: 5 }),
		api.posts(locale, { limit: 3 }),
	]);
	return (
		<Shell locale={locale} alternates={sameIn('')}>
			<section className="hero">
				<div className="container">
					<h1>{settings.tagline}</h1>
					<p>{settings.shippingNote}</p>
					<a className="btn" href={href(locale, 'shop')}>
						{t.home.shopAll}
					</a>
				</div>
			</section>
			<section className="section container">
				<div className="section__head">
					<h2>{t.home.featured}</h2>
					<a href={href(locale, 'shop')}>{t.home.shopAll}</a>
				</div>
				<ul className="grid" data-testid="products">
					{featured.docs.map((product) => (
						<ProductCard key={product.id} product={product} locale={locale} />
					))}
				</ul>
			</section>
			<section className="section container">
				<div className="section__head">
					<h2>{t.home.latest}</h2>
					<a href={href(locale, 'blog')}>{t.home.readAll}</a>
				</div>
				<ul className="grid posts" data-testid="posts">
					{posts.docs.map((post) => (
						<PostCard key={post.id} post={post} locale={locale} />
					))}
				</ul>
			</section>
		</Shell>
	);
}
