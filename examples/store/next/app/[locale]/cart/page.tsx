import { messages } from '@store/shared';
import { CartView } from '@/components/CartView';
import { Shell } from '@/components/Shell';
import { localeOf, metadataOf, sameIn, type Params } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('cart'), messages[locale].cart.title);
}

export default async function Cart({ params }: Params) {
	const locale = localeOf((await params).locale);
	return (
		<Shell locale={locale} alternates={sameIn('cart')} path="cart">
			<div className="page container">
				<h1>{messages[locale].cart.title}</h1>
				<CartView locale={locale} />
			</div>
		</Shell>
	);
}
