import { fill, type Locale, messages } from '@store/shared';

export function Pagination({
	locale,
	page,
	total,
	limit,
	link,
	go,
}: {
	locale: Locale;
	page: number;
	total: number;
	limit: number;
	link: (page: number) => string;
	/** Shows another page without loading the document again; the link is the way without script. */
	go?: (page: number) => void;
}) {
	const t = messages[locale].pagination;
	const pages = Math.max(1, Math.ceil(total / limit));
	if (pages <= 1) return null;
	const click = (n: number) =>
		go
			? (e: React.MouseEvent) => {
					e.preventDefault();
					go(n);
				}
			: undefined;
	return (
		<nav className="pagination" aria-label={t.label}>
			{page > 1 && (
				<a className="btn btn--ghost btn--small" rel="prev" href={link(page - 1)} onClick={click(page - 1)}>
					{t.previous}
				</a>
			)}
			<span>{fill(t.page, { n: page, pages })}</span>
			{page < pages && (
				<a className="btn btn--ghost btn--small" rel="next" href={link(page + 1)} onClick={click(page + 1)}>
					{t.next}
				</a>
			)}
		</nav>
	);
}
