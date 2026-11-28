import { defineConfig } from '@brace-cms/schema';

export default defineConfig({
	collections: [
		{
			slug: 'settings',
			labels: { singular: 'Site settings', plural: 'Site settings' },
			single: true,
			fields: [
				{ name: 'siteName', type: 'text', required: true },
				{ name: 'tagline', type: 'text' },
			],
		},
		{
			slug: 'authors',
			labels: { singular: 'Author', plural: 'Authors' },
			useAsTitle: 'name',
			fields: [
				{ name: 'name', type: 'text', required: true, maxLength: 100 },
				{ name: 'email', type: 'email', unique: true },
				{ name: 'website', type: 'url' },
				{ name: 'bio', type: 'textarea' },
			],
		},
		{
			slug: 'posts',
			labels: { singular: 'Post', plural: 'Posts' },
			useAsTitle: 'title',
			// websites can read posts without a key; authors need one
			access: { read: 'public' },
			preview: (doc) => `http://localhost:5173/blog/${doc.slug}`,
			fields: [
				{ name: 'title', type: 'text', required: true, maxLength: 200 },
				{ name: 'slug', type: 'slug' },
				{ name: 'cover', type: 'upload', mimeTypes: ['image/*'] },
				{ name: 'body', type: 'richText' },
				{
					name: 'content',
					label: 'Page content',
					type: 'blocks',
					blocks: [
						{
							slug: 'hero',
							label: 'Hero',
							fields: [
								{ name: 'heading', type: 'text', required: true },
								{ name: 'image', type: 'upload', mimeTypes: ['image/*'] },
							],
						},
						{ slug: 'text', label: 'Text', fields: [{ name: 'body', type: 'richText', required: true }] },
						{
							slug: 'quote',
							label: 'Quote',
							fields: [
								{ name: 'text', type: 'textarea', required: true },
								{ name: 'by', type: 'relation', to: 'authors' },
							],
						},
					],
				},
				{
					name: 'category',
					type: 'select',
					options: [
						{ value: 'news', label: 'News' },
						{ value: 'guide', label: 'Guide' },
					],
				},
				{ name: 'publishedOn', label: 'Published on', type: 'date' },
				{ name: 'readingTime', label: 'Reading time (min)', type: 'number', min: 0 },
				{ name: 'featured', type: 'boolean' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{
					name: 'seo',
					label: 'SEO',
					type: 'group',
					fields: [
						{ name: 'title', type: 'text', maxLength: 70 },
						{ name: 'description', type: 'textarea' },
					],
				},
				{
					name: 'credits',
					type: 'array',
					fields: [
						{ name: 'role', type: 'text', required: true },
						{ name: 'person', type: 'relation', to: 'authors' },
					],
				},
				{
					name: 'video',
					type: 'url',
					required: true,
					// only asked for when the post is a guide
					condition: { field: 'category', equals: 'guide' },
				},
			],
		},
	],
});
