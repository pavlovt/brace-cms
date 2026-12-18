import { PUBLIC_SITE_URL } from '$app/env/public';
import { sitemapXml } from '@store/shared';
import { cmsApi } from '#lib/server/cms.js';

export const GET = async ({ fetch }) =>
	new Response(await sitemapXml(cmsApi(fetch), PUBLIC_SITE_URL), {
		headers: { 'content-type': 'application/xml; charset=utf-8' },
	});
