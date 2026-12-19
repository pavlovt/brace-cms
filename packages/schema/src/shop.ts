// The shop: products and orders are ordinary collections, and `config.shop` says which two they are and how to reach
// Stripe. The Stripe keys are never in the config: it names the environment variables that hold them.
import { envNamePattern } from './env.ts';
import { isCurrencyCode } from './money.ts';
import type { AccessArgs, Collection, CollectionAccess, Config, Field } from './index.ts';

/**
 * Selling through Stripe Checkout. Without it there is no shop. See `productFields()` and `ordersCollection()`.
 * - `products`, `orders`: the slugs of two different collections of this config. Products need a required `money` field
 *   `price`; orders the fields `ordersCollection()` has.
 * - `currency`: the one currency the shop sells in, such as `EUR`.
 * - `stripe`: the environment variables that hold the secret key (`sk_...`) and the webhook signing secret (`whsec_...`).
 *   Defaults: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. The server won't start without them.
 * - `successUrl`, `cancelUrl`: pages of your site Stripe sends the customer back to, absolute http(s) addresses.
 *   `{locale}` in them becomes the language the checkout was asked for (`locale` in its body), or the default one;
 *   it needs `localization`.
 * - `notify`: addresses that get a notice of every new order. Needs `email`.
 * - `confirmation`: email the customer a confirmation. Default: yes when `email` is in the config.
 * - `tax`: let Stripe Tax add tax. Default: false.
 * - `shipping`: ask for a shipping address, in these countries (two capital letters, such as `DE`).
 * - `maxPerCustomer`: how many of one product or variant whose stock is counted one customer (an address, or a
 *   signed-in visitor) may hold in their open checkouts at once. Default: 10.
 * - `downloads`: for products with files to download (`productFields({ downloads: true })`): `days`, how long the
 *   links in the confirmation email work (default 7), and `times`, how often an order may download each file
 *   (default 10).
 */
export interface ShopConfig {
	products: string;
	orders: string;
	currency: string;
	stripe?: { secretKeyEnv?: string; webhookSecretEnv?: string };
	successUrl: string;
	cancelUrl: string;
	notify?: string[];
	confirmation?: boolean;
	tax?: boolean;
	shipping?: { countries: string[] };
	maxPerCustomer?: number;
	downloads?: { days?: number; times?: number };
}

/** How long an emailed download link works, and how often an order may download each file, unless `shop.downloads` says. */
export const shopDownloadDefaults = { days: 7, times: 10 };

/** The states of an order, in the order they usually come. */
export const orderStates = ['paid', 'fulfilled', 'refunded', 'cancelled'] as const;
export type OrderState = (typeof orderStates)[number];

export const defaultStripeSecretKeyEnv = 'STRIPE_SECRET_KEY';
export const defaultStripeWebhookSecretEnv = 'STRIPE_WEBHOOK_SECRET';
/** The most addresses `shop.notify` may list. */
export const maxShopNotify = 20;

/** The environment variable that holds the Stripe secret key. */
export const shopSecretKeyEnv = (shop: Pick<ShopConfig, 'stripe'>): string =>
	shop.stripe?.secretKeyEnv ?? defaultStripeSecretKeyEnv;
/** The environment variable that holds the Stripe webhook signing secret. */
export const shopWebhookSecretEnv = (shop: Pick<ShopConfig, 'stripe'>): string =>
	shop.stripe?.webhookSecretEnv ?? defaultStripeWebhookSecretEnv;

// an empty value is for `required` to judge
const wholeNumber = (value: unknown) =>
	value === undefined || value === null || Number.isInteger(value) ? true : 'Must be a whole number';

/**
 * The fields of a products collection, to put in its `fields` next to your own (title, images, description):
 * - `price`: money, required, not below 0. In the shop's currency.
 * - `sku`: text, unique. Optional.
 * - `stock`: a whole number, 0 or more. Empty means not counted, as many as you like.
 * - `variants`: rows of `name`, `sku`, `price` (empty: the product's price) and `stock` (empty: not counted), such as
 *   sizes or colours.
 * - `downloads`, with `downloads: true`: the files a buyer gets, private ones. Only signed-in users read the field
 *   (anyone else would be given the files without paying); an order that is paid or fulfilled gives links to them.
 * `currency` fixes the currency of the prices, so the admin asks for the amount only.
 */
export function productFields(options: { currency?: string; downloads?: boolean } = {}): Field[] {
	const currency = options.currency === undefined ? {} : { currency: options.currency };
	const downloads: Field[] = options.downloads
		? [
				{
					name: 'downloads',
					label: 'Downloads',
					type: 'upload',
					many: true,
					private: true,
					access: { read: ({ user }) => user !== null },
				},
			]
		: [];
	return [
		{ name: 'price', label: 'Price', type: 'money', required: true, min: 0, ...currency },
		{ name: 'sku', label: 'SKU', type: 'text', unique: true, maxLength: 100 },
		{ name: 'stock', label: 'Stock', type: 'number', min: 0, validate: wholeNumber },
		{
			name: 'variants',
			label: 'Variants',
			type: 'array',
			maxRows: 100,
			fields: [
				{ name: 'name', label: 'Name', type: 'text', required: true, maxLength: 200 },
				{ name: 'sku', label: 'SKU', type: 'text', maxLength: 100 },
				{ name: 'price', label: 'Price', type: 'money', min: 0, ...currency },
				{ name: 'stock', label: 'Stock', type: 'number', min: 0, validate: wholeNumber },
			],
		},
		...downloads,
	];
}

/**
 * Whether the caller is a user whose role is `admin`: who the default rules of `ordersCollection()` let in, and the
 * only one who may refund or cancel an order, whatever rules the orders collection is given.
 */
export const isShopAdmin = ({ user }: Pick<AccessArgs, 'user'>) => user?.role === 'admin';
const adminOnly = isShopAdmin;

/**
 * A collection for orders, to put in `collections` and name in `shop.orders`. Only admins can read or change it: an
 * order has a customer's address in it. The server writes orders itself, from Stripe's signed webhook.
 * - `state`: `paid`, `fulfilled`, `refunded` or `cancelled`. (`status` is taken by drafts and published entries.)
 * - `checkout`: text, unique, the id of the Stripe Checkout session; it makes making an order twice impossible.
 * - `email`, `name`, `visitor` (the id of the signed-in visitor, if there was one), `shippingAddress` (JSON),
 *   `paymentIntent` (Stripe's id, used for refunds).
 * - `lines`: rows of `product` (entry id), `title`, `sku`, `variant`, `quantity`, `unit` and `total` (money).
 * - `total` (what was charged), `tax` and `shippingCost` (money, when Stripe added them), `refunded` (money, what has
 *   been given back so far), and `note` for the shop owner.
 * Options: `slug` (default `orders`), `currency` to fix the currency of the money fields, `access` to let more than
 * admins in (rules you give replace the admin-only ones), and `fields` to add your own after these.
 */
export function ordersCollection(
	options: { slug?: string; currency?: string; access?: CollectionAccess; fields?: Field[] } = {},
): Collection {
	const currency = options.currency === undefined ? {} : { currency: options.currency };
	return {
		slug: options.slug ?? 'orders',
		labels: { singular: 'Order', plural: 'Orders' },
		useAsTitle: 'email',
		access: options.access ?? {
			read: adminOnly,
			create: adminOnly,
			update: adminOnly,
			delete: adminOnly,
			publish: adminOnly,
		},
		fields: [
			{
				name: 'state',
				label: 'State',
				type: 'select',
				required: true,
				index: true,
				options: [
					{ value: 'paid', label: 'Paid' },
					{ value: 'fulfilled', label: 'Fulfilled' },
					{ value: 'refunded', label: 'Refunded' },
					{ value: 'cancelled', label: 'Cancelled' },
				],
			},
			{ name: 'checkout', label: 'Checkout session', type: 'text', required: true, unique: true, maxLength: 255 },
			{ name: 'paymentIntent', label: 'Payment', type: 'text', index: true, maxLength: 255 },
			{ name: 'email', label: 'Email', type: 'email', required: true },
			{ name: 'name', label: 'Name', type: 'text', maxLength: 200 },
			{ name: 'visitor', label: 'Visitor', type: 'text', index: true, maxLength: 100 },
			{ name: 'shippingAddress', label: 'Shipping address', type: 'json' },
			{
				name: 'lines',
				label: 'Items',
				type: 'array',
				fields: [
					{ name: 'product', label: 'Product', type: 'text', required: true, maxLength: 100 },
					{ name: 'title', label: 'Title', type: 'text', required: true, maxLength: 500 },
					{ name: 'sku', label: 'SKU', type: 'text', maxLength: 100 },
					{ name: 'variant', label: 'Variant', type: 'text', maxLength: 200 },
					{ name: 'quantity', label: 'Quantity', type: 'number', required: true, min: 1, validate: wholeNumber },
					{ name: 'unit', label: 'Unit price', type: 'money', required: true, min: 0, ...currency },
					{ name: 'total', label: 'Line total', type: 'money', required: true, min: 0, ...currency },
				],
			},
			{ name: 'total', label: 'Total', type: 'money', required: true, min: 0, ...currency },
			{ name: 'tax', label: 'Tax', type: 'money', min: 0, ...currency },
			{ name: 'shippingCost', label: 'Shipping', type: 'money', min: 0, ...currency },
			{ name: 'refunded', label: 'Refunded', type: 'money', required: true, min: 0, ...currency },
			{ name: 'note', label: 'Note', type: 'textarea' },
			...(options.fields ?? []),
		],
	};
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Checks `Config.shop`, once the collections have been checked. Throws on the first problem found. */
export function checkShop(config: Pick<Config, 'shop' | 'collections' | 'email' | 'localization'>) {
	const shop = config.shop as unknown;
	if (shop === undefined) return;
	if (!isPlain(shop))
		throw new Error('shop must be an object, such as { products: "products", orders: "orders", currency: "EUR", ... }');
	const known = [
		'products',
		'orders',
		'currency',
		'stripe',
		'successUrl',
		'cancelUrl',
		'notify',
		'confirmation',
		'tax',
		'shipping',
		'maxPerCustomer',
		'downloads',
	];
	for (const key of Object.keys(shop)) {
		if (!known.includes(key)) throw new Error(`shop: unknown option "${key}"; use ${known.join(', ')}`);
	}
	if (typeof shop.currency !== 'string' || !isCurrencyCode(shop.currency))
		throw new Error('shop.currency must be a code of three capital letters, such as EUR');
	const currency = shop.currency;

	if (shop.stripe !== undefined) {
		if (!isPlain(shop.stripe))
			throw new Error('shop.stripe must be an object, such as { secretKeyEnv: "STRIPE_SECRET_KEY" }');
		for (const [key, value] of Object.entries(shop.stripe)) {
			// `secretKey` would put the key in the config, which goes into git
			if (key !== 'secretKeyEnv' && key !== 'webhookSecretEnv')
				throw new Error(
					`shop.stripe: unknown option "${key}"; use secretKeyEnv and webhookSecretEnv, the names of the environment variables that hold the keys`,
				);
			if (value !== undefined && (typeof value !== 'string' || !envNamePattern.test(value)))
				throw new Error(
					`shop.stripe.${key} must be the name of an environment variable, such as STRIPE_SECRET_KEY, not the key`,
				);
		}
		if (
			shopSecretKeyEnv(shop as Pick<ShopConfig, 'stripe'>) === shopWebhookSecretEnv(shop as Pick<ShopConfig, 'stripe'>)
		)
			throw new Error('shop.stripe: the secret key and the webhook secret need two different variables');
	}

	for (const key of ['successUrl', 'cancelUrl'] as const) {
		let url: URL | undefined;
		try {
			url = new URL(String(shop[key]));
		} catch {
			// reported below
		}
		if (typeof shop[key] !== 'string' || !url || !/^https?:$/.test(url.protocol) || url.username || url.password)
			throw new Error(
				`shop.${key} must be an absolute http or https address of your site, such as https://example.com/thanks`,
			);
		// `{locale}` is the customer's language
		if (shop[key].includes('{locale}') && !config.localization)
			throw new Error(`shop.${key} has {locale}, but the config has no localization`);
	}

	if (shop.notify !== undefined) {
		if (!Array.isArray(shop.notify) || shop.notify.length > maxShopNotify)
			throw new Error(`shop.notify must be a list of at most ${maxShopNotify} email addresses`);
		for (const address of shop.notify) {
			if (typeof address !== 'string' || address.length > 254 || !emailShape.test(address))
				throw new Error(`shop.notify: "${String(address)}" is not an email address`);
		}
		if (shop.notify.length && !config.email)
			throw new Error('shop.notify needs email in the config, to send the notices');
	}
	for (const key of ['confirmation', 'tax'] as const) {
		if (shop[key] !== undefined && typeof shop[key] !== 'boolean') throw new Error(`shop.${key} must be true or false`);
	}
	if (shop.confirmation === true && !config.email)
		throw new Error('shop.confirmation needs email in the config, to send the confirmation');
	if (
		shop.maxPerCustomer !== undefined &&
		(!Number.isInteger(shop.maxPerCustomer) ||
			(shop.maxPerCustomer as number) < 1 ||
			(shop.maxPerCustomer as number) > 10_000)
	)
		throw new Error('shop.maxPerCustomer must be a whole number from 1 to 10000');
	if (shop.shipping !== undefined) {
		const countries = isPlain(shop.shipping) ? shop.shipping.countries : undefined;
		if (!Array.isArray(countries) || !countries.length)
			throw new Error('shop.shipping.countries must list at least one country, such as ["DE", "FR"]');
		for (const country of countries) {
			if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country))
				throw new Error(
					`shop.shipping.countries: "${String(country)}" must be a code of two capital letters, such as DE`,
				);
		}
		if (new Set(countries).size !== countries.length) throw new Error('shop.shipping.countries lists a country twice');
	}

	const named = (key: 'products' | 'orders'): Collection => {
		const slug = shop[key];
		if (typeof slug !== 'string' || !slug) throw new Error(`shop.${key} must be the slug of a collection`);
		const found = config.collections.find((c) => c.slug === slug);
		if (!found) throw new Error(`shop.${key}: there is no collection "${slug}"`);
		if (found.single) throw new Error(`shop.${key}: "${slug}" has a single entry, so it can't hold ${key}`);
		return found;
	};
	const products = named('products');
	const orders = named('orders');
	if (products === orders) throw new Error('shop.products and shop.orders need two different collections');

	const field = (collection: Collection, name: string) => collection.fields.find((f) => f.name === name);
	const check = (collection: Collection, name: string, type: Field['type'], hint: string) => {
		const found = field(collection, name);
		if (!found) return undefined;
		const at = `shop: ${collection === orders ? 'orders' : 'products'} collection "${collection.slug}", field "${name}"`;
		if (found.type !== type) throw new Error(`${at} must be ${hint}`);
		if (found.localized) throw new Error(`${at} can't be localized`);
		if (found.type === 'money' && found.currency !== undefined && found.currency !== currency)
			throw new Error(`${at} is in ${found.currency}, but shop.currency is ${currency}`);
		return found;
	};
	const need = (
		collection: Collection,
		name: string,
		type: Field['type'],
		hint: string,
		extra?: (f: Field) => string | undefined,
	) => {
		const found = check(collection, name, type, hint);
		if (!found) throw new Error(`shop: collection "${collection.slug}" needs ${hint} named "${name}"`);
		const problem = extra?.(found);
		if (problem) throw new Error(`shop: collection "${collection.slug}", field "${name}" ${problem}`);
	};

	need(products, 'price', 'money', 'a money field', (f) => (f.required ? undefined : 'must be required'));
	check(products, 'sku', 'text', 'a text field');
	const stock = check(products, 'stock', 'number', 'a number field');
	if (stock?.type === 'number' && !(typeof stock.min === 'number' && stock.min >= 0))
		throw new Error(
			`shop: products collection "${products.slug}", field "stock" needs min: 0, so stock can't go below 0`,
		);
	const variants = field(products, 'variants');
	if (variants) {
		if (variants.type !== 'array')
			throw new Error(`shop: products collection "${products.slug}", field "variants" must be an array field`);
		if (variants.localized)
			throw new Error(`shop: products collection "${products.slug}", field "variants" can't be localized`);
		const row = (name: string) => variants.fields.find((f) => f.name === name);
		if (row('name')?.type !== 'text')
			throw new Error(`shop: products collection "${products.slug}", variants need a text field "name"`);
		for (const [name, type] of [
			['sku', 'text'],
			['price', 'money'],
			['stock', 'number'],
		] as const) {
			const inRow = row(name);
			if (inRow && inRow.type !== type)
				throw new Error(
					`shop: products collection "${products.slug}", field "variants": "${name}" must be a ${type} field`,
				);
			if (inRow?.type === 'money' && inRow.currency !== undefined && inRow.currency !== currency)
				throw new Error(
					`shop: products collection "${products.slug}", field "variants": "price" is in ${inRow.currency}, but shop.currency is ${currency}`,
				);
		}
	}

	// the files a buyer gets: private, and read by staff alone, or `depth` would give them to every signed-in reader
	const downloads = field(products, 'downloads');
	if (downloads) {
		const at = `shop: products collection "${products.slug}", field "downloads"`;
		if (downloads.type !== 'upload' || !downloads.many || downloads.private !== true)
			throw new Error(`${at} must be an upload field with many: true and private: true`);
		if (downloads.localized) throw new Error(`${at} can't be localized`);
		if (typeof downloads.access?.read !== 'function')
			throw new Error(
				`${at} needs an access.read rule, such as ({ user }) => user !== null: without one, everyone who is signed in and reads a product is given its files`,
			);
	}
	if (shop.downloads !== undefined) {
		if (!isPlain(shop.downloads)) throw new Error('shop.downloads must be an object, such as { days: 7, times: 10 }');
		if (!downloads)
			throw new Error(
				`shop.downloads: products collection "${products.slug}" has no "downloads" field; use productFields({ downloads: true })`,
			);
		for (const [key, value] of Object.entries(shop.downloads)) {
			const most = key === 'days' ? 365 : 1000;
			if (key !== 'days' && key !== 'times')
				throw new Error(`shop.downloads: unknown option "${key}"; use days and times`);
			if (value !== undefined && (!Number.isInteger(value) || (value as number) < 1 || (value as number) > most))
				throw new Error(`shop.downloads.${key} must be a whole number from 1 to ${most}`);
		}
	}

	if (orders.access?.read === 'public')
		throw new Error(
			`shop: orders collection "${orders.slug}" can't have access.read: 'public'; orders hold customers' details`,
		);
	need(orders, 'state', 'select', 'a select field', (f) => {
		if (f.type !== 'select') return undefined;
		const values = f.options.map((o) => o.value);
		const missing = orderStates.filter((s) => !values.includes(s));
		return missing.length ? `needs the options ${orderStates.join(', ')} (missing: ${missing.join(', ')})` : undefined;
	});
	need(orders, 'checkout', 'text', 'a text field', (f) => (f.unique ? undefined : 'must be unique'));
	need(orders, 'email', 'email', 'an email field');
	need(orders, 'lines', 'array', 'an array field');
	need(orders, 'total', 'money', 'a money field');
	need(orders, 'refunded', 'money', 'a money field');
	for (const name of ['tax', 'shippingCost']) check(orders, name, 'money', 'a money field');
	check(orders, 'paymentIntent', 'text', 'a text field');
	check(orders, 'visitor', 'text', 'a text field');
}
