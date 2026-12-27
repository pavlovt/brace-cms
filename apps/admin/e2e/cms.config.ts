// The content model of the end-to-end tests: every kind of field and every part of the admin that
// a config turns on. e2e/serve.mjs copies it into e2e/.run, where the builder may write its
// cms.schema.json, and starts brace-cms on a fresh database.
import { defineConfig, fromSchema, ordersCollection, productFields } from '@brace-cms/schema';
import schema from './cms.schema.json' with { type: 'json' };

const port = Number(process.env.E2E_PORT ?? 4500);
const smtpPort = Number(process.env.E2E_SMTP_PORT ?? 4525);
const mailPort = Number(process.env.E2E_MAIL_PORT ?? 4526);

export default defineConfig({
	url: `http://localhost:${port}`,
	email: { from: 'cms@example.com', smtp: { host: '127.0.0.1', port: smtpPort } },
	// a provider with fixed addresses, so starting a sign-in needs no network; the tests stop the browser at GitHub
	auth: {
		magicLinks: true,
		passkeys: { rpId: 'localhost', origins: [`http://localhost:${port}`] },
		providers: { github: { type: 'github', clientId: 'e2e-client', clientSecret: 'e2e-secret' } },
	},
	// the webhook tests listen on this machine, which safeFetch refuses unless told
	webhooks: { allowPrivate: true },
	// purges go to the e2e inbox, which keeps them for the tests to read at /hooks
	cache: { purge: { provider: 'url', url: `http://127.0.0.1:${mailPort}/hook/purge` } },
	// feature flags: a switch, a switch that asks first, a text, a number that asks first and a key that looks like a secret
	flags: [
		{ key: 'showBanner', type: 'boolean', value: false, description: 'Show the banner', public: true },
		{ key: 'newCheckout', type: 'boolean', value: false, description: 'The new checkout', production: true },
		{ key: 'bannerText', type: 'string', value: 'Welcome', description: 'The text of the banner', public: true },
		{ key: 'perPage', type: 'number', value: 12, description: 'Entries per page', production: true },
		{ key: 'webhookSecret', type: 'string', value: 'abc', description: 'Kept here by mistake' },
	],
	// variables the Environment tab lists; e2e/serve.mjs sets both, and the second one's value must never be shown
	env: {
		E2E_SHOP_URL: { type: 'url', description: 'The address of the shop' },
		E2E_SHOP_TOKEN: { secret: true, description: 'The token of the shop' },
	},
	// the AI help asks the fake model of e2e/inbox.mjs; a baseUrl needs no key and may be on this machine. The limits are high, since
	// the tests share the admin; the ones about limits give a user of their own
	ai: {
		provider: 'openai-compatible',
		model: 'fake',
		baseUrl: `http://127.0.0.1:${mailPort}/ai`,
		limits: { perMinute: 1000, perDay: 10000 },
	},
	localization: { locales: ['en', 'bg'] },
	// a machine translation without a provider: the text with its language in front
	translation: { translate: ({ texts, to }) => texts.map((text) => `[${to}] ${text}`) },
	// the shop's products and orders; e2e/serve.mjs sets keys that open nothing, and no test reaches Stripe: the
	// refunds themselves are in the API's tests, shop-orders.spec.ts shows the order panel and cancels
	shop: {
		products: 'goods',
		orders: 'orders',
		currency: 'EUR',
		successUrl: 'http://localhost:5173/thanks',
		cancelUrl: 'http://localhost:5173/cart',
		confirmation: false,
	},
	roles: {
		reviewer: { label: 'Reviewer', collections: { posts: ['read'], authors: ['read'] } },
		purger: { label: 'Purger', collections: { posts: ['read'] }, cache: true },
	},
	visitors: {
		links: { verify: 'http://localhost:5173/verify/{token}', reset: 'http://localhost:5173/reset/{token}' },
		fields: [{ name: 'nickname', type: 'text' }],
	},
	forms: [
		{
			slug: 'contact',
			label: 'Contact',
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'email', type: 'email', required: true },
				{ name: 'message', type: 'textarea' },
			],
			notify: { to: ['inbox@example.com'] },
			rateLimit: false,
		},
	],
	modules: [
		{
			name: 'word-count',
			label: 'Word count',
			description: 'Counts the words of a post',
			permissions: ['content:read'],
			collections: ['posts'],
			endpoints: [{ method: 'GET', path: '/word-count', handler: () => ({ words: 0 }) }],
		},
	],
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
				// only the admin may read the fee, and only the admin may change the agent: field-access.spec.ts
				{ name: 'fee', label: 'Fee', type: 'number', access: { read: ({ user }) => user?.role === 'admin' } },
				{ name: 'agent', label: 'Agent', type: 'text', access: { update: ({ user }) => user?.role === 'admin' } },
			],
		},
		{
			slug: 'posts',
			labels: { singular: 'Post', plural: 'Posts' },
			useAsTitle: 'title',
			access: { read: 'public' },
			cache: { maxAge: 60 },
			preview: (doc) => `http://localhost:5173/blog/${doc.slug}`,
			path: (doc) => (doc.slug ? `/blog/${doc.slug}` : null),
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
						{ slug: 'quote', label: 'Quote', fields: [{ name: 'text', type: 'textarea', required: true }] },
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
				{ name: 'topics', type: 'tags' },
				{
					name: 'seo',
					label: 'SEO',
					seo: true,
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
				{ name: 'video', type: 'url', required: true, condition: { field: 'category', equals: 'guide' } },
			],
		},
		{
			// every other kind of field, a review workflow, a hand-set order and localized fields
			slug: 'pages',
			labels: { singular: 'Page', plural: 'Pages' },
			useAsTitle: 'title',
			orderable: true,
			workflow: {
				stages: [
					{ name: 'draft', label: 'Draft' },
					{ name: 'review', label: 'In review' },
					{ name: 'approved', label: 'Approved' },
				],
			},
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true },
				{ name: 'summary', type: 'textarea', localized: true },
				{ name: 'contact', type: 'email' },
				{ name: 'accent', type: 'color' },
				{ name: 'opensAt', label: 'Opens at', type: 'datetime' },
				{ name: 'data', type: 'json' },
				{ name: 'notes', type: 'json', localized: true },
				{ name: 'rows', type: 'array', fields: [{ name: 'payload', type: 'json' }] },
				{ name: 'gallery', type: 'upload', many: true },
				{ name: 'handout', type: 'upload', private: true },
				{ name: 'related', type: 'relation', to: 'posts', many: true },
				{ name: 'video', type: 'embed' },
			],
		},
		{
			// money: an amount in any currency with limits, and one in euro only
			slug: 'products',
			labels: { singular: 'Product', plural: 'Products' },
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'price', type: 'money', min: 0, max: 100_000_00 },
				{ name: 'deposit', type: 'money', currency: 'EUR' },
				{ name: 'note', type: 'text' },
			],
		},
		{
			slug: 'goods',
			labels: { singular: 'Good', plural: 'Goods' },
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [{ name: 'title', type: 'text', required: true }, ...productFields({ currency: 'EUR' })],
		},
		ordersCollection({ currency: 'EUR' }),
		// the ones made in the builder, saved in cms.schema.json
		...fromSchema(schema),
	],
});
