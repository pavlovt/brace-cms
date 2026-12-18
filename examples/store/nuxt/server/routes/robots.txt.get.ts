import { robotsTxt } from '@store/shared';

export default defineEventHandler((event) => {
	setHeader(event, 'content-type', 'text/plain; charset=utf-8');
	return robotsTxt(useRuntimeConfig(event).public.siteUrl);
});
