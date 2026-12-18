import { notFound } from 'next/navigation';
import { Prose } from '@/components/Prose';
import { Shell } from '@/components/Shell';
import { api } from '@/lib/cms';
import { localeOf, metadataOf, type Alternates, type Params } from '@/lib/page';

type Props = Params<{ slug: string }>;

async function load({ params }: Props) {
	const { locale: raw, slug } = await params;
	const locale = localeOf(raw);
	const page = await api.page(locale, slug);
	if (!page) notFound();
	const [slugs, faqs] = await Promise.all([api.pageSlugs(page.id), page.template === 'faq' ? api.faqs(locale) : []]);
	const alternates: Alternates = slugs ? { en: `/en/${slugs.en}`, es: `/es/${slugs.es}` } : { en: `/en/${slug}`, es: `/es/${slug}` };
	return { locale, page, faqs, alternates };
}

export async function generateMetadata(props: Props) {
	const { locale, page, alternates } = await load(props);
	return metadataOf(locale, alternates, page.seoTitle || page.title, page.seoDescription || page.summary);
}

export default async function CmsPage(props: Props) {
	const { locale, page, faqs, alternates } = await load(props);
	return (
		<Shell locale={locale} alternates={alternates} path={page.slug}>
			<div className="page container narrow">
				<h1>{page.title}</h1>
				<Prose value={page.body} />
				{faqs.length > 0 && (
					<div className="faq">
						{faqs.map((faq) => (
							<details key={faq.id}>
								<summary>{faq.question}</summary>
								<p>{faq.answer}</p>
							</details>
						))}
					</div>
				)}
			</div>
		</Shell>
	);
}
