import { createApi } from '@store/shared';

/** The CMS as the server reaches it. */
export const api = createApi(process.env.CMS_URL ?? process.env.NEXT_PUBLIC_CMS_URL ?? 'http://localhost:4000');

/** The CMS as the browser reaches it (inlined at build): for pictures, the checkout and the contact form. */
export const publicCms = process.env.NEXT_PUBLIC_CMS_URL ?? 'http://localhost:4000';

/** This site's own address, for canonical links, the sitemap and Stripe's return pages. */
export const siteUrl = (process.env.SITE_URL ?? 'http://localhost:5302').replace(/\/+$/, '');
