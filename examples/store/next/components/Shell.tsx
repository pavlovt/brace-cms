import { href, locales, messages, type Locale } from '@store/shared';
import { pagesOf, settingsOf, type Alternates } from '@/lib/page';
import { CartLink } from './CartLink';

/**
 * The header and footer around a page. A page says where its translations are (`alternates`), which a layout
 * could not know, so each page wraps itself in this.
 */
export async function Shell({
	locale,
	alternates,
	path,
	children,
}: {
	locale: Locale;
	alternates: Alternates;
	/** The first part of the page's address after the language, to mark the menu link of the section it is in. */
	path?: string;
	children: React.ReactNode;
}) {
	const t = messages[locale];
	const [settings, pages] = await Promise.all([settingsOf(locale), pagesOf(locale)]);
	const current = (target: string) => (path === target || path?.startsWith(`${target}/`) ? 'page' : undefined);
	return (
		<>
			<a className="skip" href="#content">
				{t.skip}
			</a>
			<header className="site-header">
				<div className="container site-header__inner">
					<a className="brand" href={href(locale)}>
						{settings.siteName}
					</a>
					<nav aria-label={t.nav.menu}>
						<ul className="nav">
							<li>
								<a href={href(locale, 'shop')} aria-current={current('shop')}>
									{t.nav.shop}
								</a>
							</li>
							<li>
								<a href={href(locale, 'blog')} aria-current={current('blog')}>
									{t.nav.blog}
								</a>
							</li>
							{pages
								.filter((p) => p.menu === 'header')
								.map((p) => (
									<li key={p.id}>
										<a href={href(locale, p.slug)} aria-current={current(p.slug)}>
											{p.title}
										</a>
									</li>
								))}
							<li>
								<a href={href(locale, 'contact')} aria-current={current('contact')}>
									{t.nav.contact}
								</a>
							</li>
						</ul>
					</nav>
					<div className="tools">
						<a href={href(locale, 'search')}>{t.nav.search}</a>
						<a href={href(locale, 'cart')}>
							{t.nav.cart}
							<CartLink />
						</a>
						<div className="lang" role="group" aria-label={t.language}>
							{locales.map((l) => (
								<a key={l} href={alternates[l]} hrefLang={l} lang={l} aria-current={l === locale ? 'true' : undefined}>
									{l.toUpperCase()}
								</a>
							))}
						</div>
					</div>
				</div>
			</header>
			<main id="content">{children}</main>
			<footer className="site-footer">
				<div className="container site-footer__inner">
					<div>
						<strong>{settings.siteName}</strong>
						<p>{settings.tagline}</p>
						<p>{settings.shippingNote}</p>
						<p className="sans">{t.footer.rights}</p>
					</div>
					<nav aria-label={t.footer.pages}>
						<h2>{t.footer.pages}</h2>
						<ul>
							{pages
								.filter((p) => p.menu === 'footer')
								.map((p) => (
									<li key={p.id}>
										<a href={href(locale, p.slug)}>{p.title}</a>
									</li>
								))}
						</ul>
					</nav>
				</div>
			</footer>
		</>
	);
}
