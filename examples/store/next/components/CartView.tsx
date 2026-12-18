'use client';
import { useState, type FormEvent } from 'react';
import { cartTotal, checkoutError, checkoutItems, createApi, formatMoney, href, messages, type Locale } from '@store/shared';
import { cartActions, useCart } from '@/lib/cart';
import { publicCms } from '@/lib/cms';

export function CartView({ locale }: { locale: Locale }) {
	const t = messages[locale];
	const lines = useCart();
	const [email, setEmail] = useState('');
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState('');

	async function pay(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setProblem('');
		try {
			// the CMS reads every price again; the cart sends only what and how many
			const { url } = await createApi(publicCms).checkout(checkoutItems(lines), locale, email.trim() || undefined);
			location.href = url;
		} catch (e) {
			setProblem(t.cart.errors[checkoutError(e)]);
			setBusy(false);
		}
	}

	if (lines.length === 0)
		return (
			<>
				<p>{t.cart.empty}</p>
				<p>
					<a className="btn" href={href(locale, 'shop')}>
						{t.cart.continue}
					</a>
				</p>
			</>
		);

	return (
		<form onSubmit={pay}>
			<table className="cart">
				<thead>
					<tr>
						<th>{t.cart.product}</th>
						<th>{t.cart.price}</th>
						<th>{t.cart.quantity}</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{lines.map((line) => (
						<tr key={line.product + (line.variant ?? '')}>
							<td>
								<div className="cart__item">
									{line.image && <img src={line.image} alt="" width={64} height={64} />}
									<span>
										<a href={href(locale, 'shop', line.slug)}>{line.title}</a>
										{line.variant && (
											<>
												<br />
												<span className="card__meta">{line.variant}</span>
											</>
										)}
									</span>
								</div>
							</td>
							<td className="price">{formatMoney(line.unit, locale)}</td>
							<td>
								<input
									type="number"
									min={1}
									max={99}
									aria-label={t.cart.quantity}
									defaultValue={line.quantity}
									onInput={(e) => {
										// while typing, only a number that makes sense counts: an empty box is not "remove"
										const n = e.currentTarget.valueAsNumber;
										if (n >= 1) cartActions.set(line, n);
									}}
									onBlur={(e) => {
										e.currentTarget.value = String(line.quantity);
									}}
								/>
							</td>
							<td>
								<button className="btn btn--ghost btn--small" type="button" onClick={() => cartActions.set(line, 0)}>
									{t.cart.remove}
								</button>
							</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="cart__total">
				{t.cart.total}: <span data-testid="cart-total">{formatMoney(cartTotal(lines), locale)}</span>
			</p>
			<div className="cart__actions">
				<div className="field">
					<label htmlFor="email">{t.cart.email}</label>
					<input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
					<span className="card__meta">{t.cart.note}</span>
				</div>
				<button className="btn" type="submit" disabled={busy}>
					{busy ? t.cart.working : t.cart.checkout}
				</button>
			</div>
			{problem && (
				<p className="notice notice--error" role="alert">
					{problem}
				</p>
			)}
		</form>
	);
}
