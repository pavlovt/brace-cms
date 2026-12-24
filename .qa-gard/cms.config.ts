// The content model of the repository's cms.config.ts, with what the flows also need: sign-in links
// by email and visitor accounts. Nothing listens on the mail port: no flow has mail to receive.
import { defineConfig } from '@brace-cms/schema';
import base from '../cms.config.ts';

export default defineConfig({
	...base,
	url: 'http://127.0.0.1:4610',
	email: { from: 'cms@example.com', smtp: { host: '127.0.0.1', port: 4612 } },
	auth: { magicLinks: true },
	visitors: {
		links: { verify: 'http://127.0.0.1:4610/verify/{token}', reset: 'http://127.0.0.1:4610/reset/{token}' },
	},
});
