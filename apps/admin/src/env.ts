import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	CMS_API_URL: {
		description: 'Base URL of the brace-cms content API',
		schema: (value) => value || 'http://localhost:4000',
	},
});
