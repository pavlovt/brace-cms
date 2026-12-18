import { messages } from '@store/shared';
import { ContactForm } from '@/components/ContactForm';
import { Shell } from '@/components/Shell';
import { localeOf, metadataOf, sameIn, type Params } from '@/lib/page';

export async function generateMetadata({ params }: Params) {
	const locale = localeOf((await params).locale);
	const t = messages[locale];
	return metadataOf(locale, sameIn('contact'), t.contact.title, t.contact.intro);
}

export default async function Contact({ params }: Params) {
	const locale = localeOf((await params).locale);
	const t = messages[locale];
	return (
		<Shell locale={locale} alternates={sameIn('contact')} path="contact">
			<div className="page container narrow">
				<h1>{t.contact.title}</h1>
				<p className="lead">{t.contact.intro}</p>
				<ContactForm locale={locale} />
			</div>
		</Shell>
	);
}
