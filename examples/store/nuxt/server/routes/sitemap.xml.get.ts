import { createApi, sitemapXml } from '@store/shared';

export default defineEventHandler(async (event) => {
	const config = useRuntimeConfig(event);
	setHeader(event, 'content-type', 'application/xml; charset=utf-8');
	return sitemapXml(createApi(config.cmsUrl), config.public.siteUrl);
});
