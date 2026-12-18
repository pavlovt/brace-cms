import { href, messages } from '@store/shared';
import { ClearCart } from '@/components/ClearCart';
import { Shell } from '@/components/Shell';
import { localeOf, metadataOf, sameIn, type Params } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	return metadataOf(locale, sameIn('thanks'), messages[locale].thanks.title);
}

export default async function Thanks({ params }: Params) {
	const locale = localeOf((await params).locale);
	const t = messages[locale];
	return (
		<Shell locale={locale} alternates={sameIn('thanks')}>
			<div className="page container narrow">
				<h1>{t.thanks.title}</h1>
				<p className="lead">{t.thanks.text}</p>
				<p>
					<a className="btn" href={href(locale, 'shop')}>
						{t.thanks.back}
					</a>
				</p>
			</div>
			<ClearCart />
		</Shell>
	);
}
