import { fill, formatMoney, href, mediaUrl, messages, priceRange, soldOut, type Locale, type Product } from '@store/shared';
import { publicCms } from '@/lib/cms';

export function ProductCard({ product, locale }: { product: Product; locale: Locale }) {
	const t = messages[locale];
	const range = priceRange(product);
	const image = mediaUrl(publicCms, product.image);
	const price = formatMoney(range.from, locale);
	return (
		<li className="card">
			{image && <img className="card__image" src={image} alt="" loading="lazy" width={400} height={300} />}
			<div className="card__body">
				{product.category && <span className="card__meta">{product.category.name}</span>}
				<h3 className="card__title">
					<a href={href(locale, 'shop', product.slug)}>{product.title}</a>
				</h3>
				<p className="card__meta">{product.summary}</p>
				<p className="price">
					{range.varies ? fill(t.shop.from, { price }) : price}{' '}
					{soldOut(product) && <span className="tag tag--out">{t.shop.soldOut}</span>}
				</p>
			</div>
		</li>
	);
}
