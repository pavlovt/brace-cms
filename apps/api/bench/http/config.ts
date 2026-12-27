// The content model of the benchmark: the same for every variant, so it uses only what `main` has too.
import type { Config } from '@brace-cms/schema';

export const categories = ['news', 'guide', 'release', 'story', 'note'];
export const locales = ['en', 'bg', 'ar'];

export const model = {
	localization: { locales, defaultLocale: 'en' },
	collections: [
		{
			slug: 'authors',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'bio', type: 'textarea', localized: true },
				{ name: 'photo', type: 'upload' },
			],
		},
		{
			slug: 'topics',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'slug', type: 'slug', from: 'name' },
			],
		},
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true },
				{ name: 'summary', type: 'textarea', localized: true },
				{ name: 'body', type: 'textarea' },
				{ name: 'code', type: 'text' },
				{ name: 'rank', type: 'number', index: true },
				{ name: 'category', type: 'select', options: categories.map((value) => ({ value })), index: true },
				{ name: 'tags', type: 'tags' },
				{ name: 'author', type: 'relation', to: 'authors', index: true },
				{ name: 'topics', type: 'relation', to: 'topics', many: true },
				{ name: 'related', type: 'relation', to: 'posts', many: true },
				{ name: 'cover', type: 'upload' },
			],
		},
		{
			slug: 'guides',
			useAsTitle: 'title',
			access: { read: 'public' },
			workflow: { stages: [{ name: 'draft' }, { name: 'review' }, { name: 'approved' }] },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'content', type: 'richText' },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
	],
} as unknown as Config;
