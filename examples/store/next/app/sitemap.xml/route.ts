import { sitemapXml } from '@store/shared';
import { api, siteUrl } from '@/lib/cms';

export const dynamic = 'force-dynamic';

export async function GET() {
	return new Response(await sitemapXml(api, siteUrl), { headers: { 'content-type': 'application/xml; charset=utf-8' } });
}
