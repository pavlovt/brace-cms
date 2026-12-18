import { defineEnvVars } from '@sveltejs/kit/env';

const cms = (value: string | undefined) => value || 'http://localhost:4000';

/** The address of this site as the world sees it, for canonical links, the sitemap and Stripe's return pages. */
const site = (value: string | undefined) => (value || 'http://localhost:5301').replace(/\/+$/, '');

export const variables = defineEnvVars({
	/** The CMS as the server reaches it. */
	CMS_URL: { schema: cms },
	/** The CMS as the browser reaches it: for pictures, the checkout and the contact form. */
	PUBLIC_CMS_URL: { public: true, schema: cms },
	PUBLIC_SITE_URL: { public: true, schema: site },
});
