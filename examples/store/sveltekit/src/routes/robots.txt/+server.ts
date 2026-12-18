import { PUBLIC_SITE_URL } from '$app/env/public';
import { robotsTxt } from '@store/shared';

export const GET = () =>
	new Response(robotsTxt(PUBLIC_SITE_URL), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
