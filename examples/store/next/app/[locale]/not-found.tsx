import { headers } from 'next/headers';
import { href, isLocale, messages, defaultLocale } from '@store/shared';
import { Shell } from '@/components/Shell';
import { sameIn } from '@/lib/page';

export default async function NotFound() {
	// not-found pages get no params: the language is the first part of the address that was asked for
	const path = (await headers()).get('x-pathname') ?? '';
	const first = path.split('/')[1];
	const locale = isLocale(first) ? first : defaultLocale;
	const t = messages[locale];
	return (
		<Shell locale={locale} alternates={sameIn('')}>
			<div className="page container">
				<h1>{t.notFound.title}</h1>
				<p>{t.notFound.text}</p>
				<p>
					<a className="btn" href={href(locale)}>
						{t.notFound.home}
					</a>
				</p>
			</div>
		</Shell>
	);
}
