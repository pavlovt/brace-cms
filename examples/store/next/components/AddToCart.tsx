'use client';
import { useState, type FormEvent } from 'react';
import { fill, mediaUrl, messages, soldOut, stockOf, type Locale, type Product } from '@store/shared';
import { cartActions } from '@/lib/cart';
import { publicCms } from '@/lib/cms';

export function AddToCart({ product, locale }: { product: Product; locale: Locale }) {
	const t = messages[locale];
	const variants = product.variants ?? [];
	// starts on the first size that can be bought
	const [variant, setVariant] = useState(variants.find((v) => v.stock !== 0)?.name ?? '');
	const [quantity, setQuantity] = useState(1);
	const [added, setAdded] = useState(false);

	const left = stockOf(product, variant || undefined);
	const unavailable = soldOut(product) || left === 0;
	const unit = variants.find((v) => v.name === variant)?.price ?? product.price;

	function add(event: FormEvent) {
		event.preventDefault();
		cartActions.add(
			{
				product: product.id,
				...(variant ? { variant } : {}),
				title: product.title,
				slug: product.slug,
				unit,
				image: mediaUrl(publicCms, product.image),
			},
			quantity,
		);
		setAdded(true);
	}

	return (
		<form onSubmit={add}>
			{variants.length > 0 && (
				<div className="field">
					<label htmlFor="variant">{t.shop.option}</label>
					<select
						id="variant"
						name="variant"
						value={variant}
						onChange={(e) => {
							setVariant(e.target.value);
							setAdded(false);
						}}
					>
						{variants.map((v) => (
							<option key={v.name} value={v.name} disabled={v.stock === 0}>
								{v.name}
								{v.stock === 0 ? ` – ${t.shop.soldOut}` : ''}
							</option>
						))}
					</select>
				</div>
			)}
			<div className="row">
				<div className="field">
					<label htmlFor="quantity">{t.shop.quantity}</label>
					<input
						id="quantity"
						type="number"
						min={1}
						max={left ?? 99}
						value={quantity}
						onChange={(e) => setQuantity(Math.max(1, Math.floor(e.target.valueAsNumber) || 1))}
					/>
				</div>
				<button className="btn" type="submit" disabled={unavailable}>
					{unavailable ? t.shop.soldOut : t.shop.add}
				</button>
			</div>
			{left !== null && left > 0 && left <= 5 && <p className="card__meta">{fill(t.shop.lowStock, { n: left })}</p>}
			<p className="notice notice--ok" role="status" hidden={!added}>
				{added ? t.shop.added : ''}
			</p>
		</form>
	);
}
