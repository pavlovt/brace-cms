// A content model with every field type, for the generated types and the client.
import { defineConfig } from '@brace-cms/schema';

export default defineConfig({
	localization: { locales: ['en', 'bg'] },
	sites: [{ name: 'main' }, { name: 'shop', domains: ['shop.test'] }],
	collections: [
		{
			slug: 'settings',
			single: true,
			access: { read: 'public' },
			fields: [{ name: 'siteName', type: 'text', required: true, localized: true }],
		},
		{
			slug: 'authors',
			useAsTitle: 'name',
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'photo', type: 'upload' },
			],
		},
		{
			slug: 'blog-posts',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true },
				{ name: 'slug', type: 'slug', localized: true },
				{ name: 'summary', type: 'textarea' },
				{ name: 'views', type: 'number' },
				{ name: 'featured', type: 'boolean' },
				{ name: 'price', type: 'money' },
				{ name: 'deposit', type: 'money', currency: 'EUR' },
				{ name: 'day', type: 'date' },
				{ name: 'at', type: 'datetime' },
				{ name: 'kind', type: 'select', required: true, options: [{ value: 'news' }, { value: 'guide' }] },
				{ name: 'contact', type: 'email' },
				{ name: 'link', type: 'url' },
				{ name: 'color', type: 'color' },
				{ name: 'meta', type: 'json' },
				{ name: 'body', type: 'richText' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{ name: 'related', type: 'relation', to: 'blog-posts', many: true },
				{ name: 'cover', type: 'upload' },
				{ name: 'gallery', type: 'upload', many: true },
				{
					name: 'seo',
					type: 'group',
					fields: [
						{ name: 'title', type: 'text' },
						{ name: 'image', type: 'upload' },
					],
				},
				{
					name: 'links',
					type: 'array',
					fields: [
						{ name: 'url', type: 'url', required: true },
						{ name: 'author', type: 'relation', to: 'authors' },
					],
				},
				{
					name: 'content',
					type: 'blocks',
					blocks: [
						{ slug: 'hero', fields: [{ name: 'heading', type: 'text', required: true }] },
						{ slug: 'divider', fields: [] },
					],
				},
				{ name: 'video', type: 'url', required: true, condition: { field: 'kind', equals: 'guide' } },
				{ name: 'notes', type: 'text', access: { read: ({ user }) => user !== null } },
			],
		},
		{
			slug: 'pages',
			workflow: { stages: [{ name: 'draft' }, { name: 'review' }] },
			fields: [{ name: 'title', type: 'text', required: true }],
		},
	],
});
