import { defineConfig } from '@brace-cms/cms';

export default defineConfig({
	collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text', required: true }] }],
});
