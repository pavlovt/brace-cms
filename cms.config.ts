import { defineConfig } from '@brace-cms/schema';

export default defineConfig({
	collections: [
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
			fields: [
				{ name: 'title', type: 'text', required: true, maxLength: 200 },
				{ name: 'slug', type: 'slug' },
				{ name: 'body', type: 'textarea' },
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
			],
		},
	],
});
