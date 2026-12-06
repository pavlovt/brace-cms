import { defineConfig } from 'brace-cms';

export default defineConfig({
	collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text', required: true }] }],
});
