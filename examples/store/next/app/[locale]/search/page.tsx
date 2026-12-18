import { fill, href, messages } from '@store/shared';
import { PostCard } from '@/components/PostCard';
import { ProductCard } from '@/components/ProductCard';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { first, localeOf, metadataOf, sameIn, type Params, type Search } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('search'), messages[locale].search.title);
}

export default async function SearchPage({ params, searchParams }: Params & Search) {
	const locale = localeOf((await params).locale);
	const t = messages[locale];
	const q = (first((await searchParams).q) ?? '').trim().slice(0, 100);
	const results = await api.search(locale, q);
	const found = results.products.length + results.posts.length;
	return (
		<Shell locale={locale} alternates={sameIn('search', q ? `?q=${encodeURIComponent(q)}` : '')}>
			<div className="page container">
				<h1>{t.search.title}</h1>
				<form className="search" method="get" action={href(locale, 'search')} role="search">
					<label className="visually-hidden" htmlFor="q">
						{t.search.label}
					</label>
					<input id="q" name="q" type="search" defaultValue={q} placeholder={t.search.placeholder} />
					<button className="btn" type="submit">
						{t.search.button}
					</button>
				</form>
				{q &&
					(found === 0 ? (
						<p className="notice">{fill(t.search.none, { q })}</p>
					) : (
						<>
							<p className="lead">{fill(t.search.results, { n: found, q })}</p>
							{results.products.length > 0 && (
								<>
									<h2>{t.search.products}</h2>
									<ul className="grid" data-testid="products">
										{results.products.map((product) => (
											<ProductCard key={product.id} product={product} locale={locale} />
										))}
									</ul>
								</>
							)}
							{results.posts.length > 0 && (
								<>
									<h2>{t.search.posts}</h2>
									<ul className="grid posts" data-testid="posts">
										{results.posts.map((post) => (
											<PostCard key={post.id} post={post} locale={locale} />
										))}
									</ul>
								</>
							)}
						</>
					))}
			</div>
		</Shell>
	);
}
