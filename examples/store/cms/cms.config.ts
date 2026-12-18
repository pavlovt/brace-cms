// The content model of the store: a small coffee roastery with a shop, a blog and a few pages, in English and Spanish.
// Every site in this folder reads it through the same API.
import { defineConfig, ordersCollection, productFields, type Field } from '@brace-cms/cms';

// The sites that may call the API from a browser (the cart, checkout and contact form).
const sites = ['http://localhost:5301', 'http://localhost:5302', 'http://localhost:5303', 'http://localhost:5304'];
// The site Stripe sends a customer back to: the one you are trying.
const siteUrl = process.env.SITE_URL ?? sites[0];

// for search engines; a group can't be localized, so these are two fields
const seo: Field[] = [
	{ name: 'seoTitle', label: 'SEO title', type: 'text', localized: true, maxLength: 70 },
	{ name: 'seoDescription', label: 'SEO description', type: 'textarea', localized: true },
];

export default defineConfig({
	localization: { locales: ['en', 'es'] },
	cors: { origins: sites },
	collections: [
		{
			slug: 'settings',
			labels: { singular: 'Site settings', plural: 'Site settings' },
			single: true,
			access: { read: 'public' },
			fields: [
				{ name: 'siteName', type: 'text', required: true, localized: true },
				{ name: 'tagline', type: 'text', localized: true },
				{ name: 'contactEmail', type: 'email' },
				{ name: 'shippingNote', type: 'text', localized: true },
			],
		},
		{
			slug: 'authors',
			labels: { singular: 'Author', plural: 'Authors' },
			useAsTitle: 'name',
			access: { read: 'public' },
			fields: [
				{ name: 'name', type: 'text', required: true, maxLength: 100 },
				{ name: 'bio', type: 'textarea', localized: true },
			],
		},
		{
			slug: 'categories',
			labels: { singular: 'Category', plural: 'Categories' },
			useAsTitle: 'name',
			access: { read: 'public' },
			orderable: true,
			fields: [
				{ name: 'name', type: 'text', required: true, localized: true },
				{ name: 'slug', type: 'slug', localized: true },
				{ name: 'description', type: 'textarea', localized: true },
			],
		},
		{
			slug: 'products',
			labels: { singular: 'Product', plural: 'Products' },
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true },
				{ name: 'slug', type: 'slug', localized: true },
				{ name: 'summary', type: 'textarea', localized: true },
				{ name: 'description', type: 'richText', localized: true },
				{ name: 'image', type: 'upload', mimeTypes: ['image/*'] },
				{ name: 'category', type: 'relation', to: 'categories' },
				{ name: 'featured', type: 'boolean' },
				...productFields({ currency: 'EUR' }),
				...seo,
			],
		},
		{
			slug: 'posts',
			labels: { singular: 'Post', plural: 'Posts' },
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true, maxLength: 200 },
				{ name: 'slug', type: 'slug', localized: true },
				{ name: 'excerpt', type: 'textarea', localized: true },
				{ name: 'body', type: 'richText', localized: true },
				{ name: 'cover', type: 'upload', mimeTypes: ['image/*'] },
				{ name: 'publishedOn', label: 'Published on', type: 'date' },
				{ name: 'author', type: 'relation', to: 'authors' },
				{ name: 'products', label: 'Products in this post', type: 'relation', to: 'products', many: true },
				{ name: 'featured', type: 'boolean' },
				...seo,
			],
		},
		{
			// about, shipping, terms, privacy, cookies: one entry per page, with both languages in it
			slug: 'pages',
			labels: { singular: 'Page', plural: 'Pages' },
			useAsTitle: 'title',
			access: { read: 'public' },
			orderable: true,
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true },
				{ name: 'slug', type: 'slug', localized: true },
				{ name: 'summary', type: 'textarea', localized: true },
				{ name: 'body', type: 'richText', localized: true },
				{
					name: 'template',
					type: 'select',
					options: [
						{ value: 'default', label: 'Text' },
						{ value: 'faq', label: 'Text, then the questions' },
					],
				},
				{
					name: 'menu',
					label: 'Shown in',
					type: 'select',
					options: [
						{ value: 'header', label: 'The header' },
						{ value: 'footer', label: 'The footer' },
						{ value: 'none', label: 'No menu' },
					],
				},
				...seo,
			],
		},
		{
			slug: 'faqs',
			labels: { singular: 'Question', plural: 'Questions' },
			useAsTitle: 'question',
			access: { read: 'public' },
			orderable: true,
			fields: [
				{ name: 'question', type: 'text', required: true, localized: true },
				{ name: 'answer', type: 'textarea', required: true, localized: true },
			],
		},
		ordersCollection({ currency: 'EUR' }),
	],
	forms: [
		{
			slug: 'contact',
			label: 'Contact',
			fields: [
				{ name: 'name', type: 'text', required: true, maxLength: 100 },
				{ name: 'email', type: 'email', required: true },
				{ name: 'message', type: 'textarea', required: true, maxLength: 4000 },
			],
			retentionDays: 180,
			// 5 messages in 10 minutes per address, unless CONTACT_LIMIT says otherwise (the tests send a few on every run)
			rateLimit: { max: Number(process.env.CONTACT_LIMIT ?? 5), minutes: 10 },
		},
	],
	// Selling needs a Stripe key (STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET). Without it the shop is a catalogue:
	// products can be browsed, and the sites say checkout is not set up.
	...(process.env.STRIPE_SECRET_KEY
		? {
				shop: {
					products: 'products',
					orders: 'orders',
					currency: 'EUR',
					successUrl: `${siteUrl}/{locale}/thanks`,
					cancelUrl: `${siteUrl}/{locale}/cart`,
					shipping: { countries: ['ES', 'DE', 'FR', 'IT', 'PT'] },
				},
			}
		: {}),
});
