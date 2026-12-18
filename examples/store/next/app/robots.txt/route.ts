import { robotsTxt } from '@store/shared';
import { siteUrl } from '@/lib/cms';

export const dynamic = 'force-dynamic';

export function GET() {
	return new Response(robotsTxt(siteUrl), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
