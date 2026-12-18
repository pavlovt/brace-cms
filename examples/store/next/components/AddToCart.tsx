'use client';
import { $derived, $state } from '@re-runes/react';
import type { FormEvent } from 'react';
import { fill, type Locale, mediaUrl, messages, type Product, soldOut, stockOf } from '@store/shared';
import { cart } from '@/lib/cart.rune';
import { publicCms } from '@/lib/cms';

export function AddToCart({ product, locale }: { product: Product; locale: Locale }) {
	const t = messages[locale];
	const variants = product.variants ?? [];
	// starts on the first size that can be bought
	let variant = $state(variants.find((v) => v.stock !== 0)?.name ?? '');
	let quantity = $state(1);
	let added = $state(false);

	const left = $derived(stockOf(product, variant || undefined));
	const unavailable = $derived(soldOut(product) || left === 0);
	const unit = $derived(variants.find((v) => v.name === variant)?.price ?? product.price);

	function add(event: FormEvent) {
		event.preventDefault();
		cart.add(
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
		added = true;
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
							variant = e.target.value;
							added = false;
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
						onChange={(e) => {
							quantity = Math.max(1, Math.floor(e.target.valueAsNumber) || 1);
						}}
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
