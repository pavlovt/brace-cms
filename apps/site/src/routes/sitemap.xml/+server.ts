import { resolve } from '$app/paths';
import { guides } from '#lib/server/guides.js';

export const prerender = true;
// the file is sitemap.xml, not sitemap.xml/index.html
export const trailingSlash = 'never';

export const GET = () => {
	const urls = ['/', '/docs/', '/tour/', ...guides.map((g) => `/docs/${g.slug}/`)];
	const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((path) => `  <url><loc>https://pavlovt.github.io${resolve('/')}${path.slice(1)}</loc></url>`).join('\n')}
</urlset>
`;
	return new Response(body, { headers: { 'content-type': 'application/xml' } });
};
