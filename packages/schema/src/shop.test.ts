import { describe, expect, it } from 'vitest';
import {
	defineConfig,
	ordersCollection,
	productFields,
	shopSecretKeyEnv,
	shopWebhookSecretEnv,
	type Collection,
	type Config,
	type Field,
	type ShopConfig,
} from './index.ts';

const shop = (over: Record<string, unknown> = {}): ShopConfig =>
	({
		products: 'products',
		orders: 'orders',
		currency: 'EUR',
		successUrl: 'https://example.com/thanks',
		cancelUrl: 'https://example.com/cart',
		...over,
	}) as ShopConfig;

const products = (fields: Field[] = productFields()): Collection => ({
	slug: 'products',
	access: { read: 'public' },
	fields: [{ name: 'title', type: 'text', required: true }, ...fields],
});

const build = (over: Partial<Config> = {}) =>
	defineConfig({ collections: [products(), ordersCollection()], shop: shop(), ...over });

/** The config with one field of one collection changed, or removed with `undefined`. */
const without = (collection: 'products' | 'orders', name: string, change?: (f: Field) => Field) => {
	const make = (c: Collection): Collection => ({
		...c,
		useAsTitle: undefined,
		fields: c.fields.flatMap((f) => (f.name !== name ? [f] : change ? [change(f)] : [])),
	});
	return () =>
		defineConfig({
			collections: [
				collection === 'products' ? make(products()) : products(),
				collection === 'orders' ? make(ordersCollection()) : ordersCollection(),
			],
			shop: shop(),
		});
};

describe('productFields', () => {
	it('gives price, sku, stock and variants', () => {
		const fields = productFields();
		expect(fields.map((f) => f.name)).toEqual(['price', 'sku', 'stock', 'variants']);
		expect(fields[0]).toMatchObject({ type: 'money', required: true, min: 0 });
		expect(fields[1]).toMatchObject({ type: 'text', unique: true });
		expect(fields[2]).toMatchObject({ type: 'number', min: 0 });
		expect(fields[2].required).toBeUndefined();
		const variants = fields[3];
		expect(variants.type).toBe('array');
		expect(variants.type === 'array' && variants.fields.map((f) => `${f.name}:${f.type}`)).toEqual([
			'name:text',
			'sku:text',
			'price:money',
			'stock:number',
		]);
	});

	it('refuses a stock that is not a whole number', () => {
		const stock = productFields().find((f) => f.name === 'stock');
		expect(stock?.validate?.(3, {})).toBe(true);
		expect(stock?.validate?.(1.5, {})).toBe('Must be a whole number');
		// not counted
		expect(stock?.validate?.(undefined, {})).toBe(true);
		expect(stock?.validate?.(null, {})).toBe(true);
	});

	it('fixes the currency of every price with the option', () => {
		const fields = productFields({ currency: 'USD' });
		expect(fields[0]).toMatchObject({ currency: 'USD' });
		const variants = fields[3];
		expect(variants.type === 'array' && variants.fields.find((f) => f.name === 'price')).toMatchObject({
			currency: 'USD',
		});
		expect(productFields()[0]).not.toHaveProperty('currency');
	});

	it('passes defineConfig in a collection, and gives fresh objects each time', () => {
		expect(() => defineConfig({ collections: [products()] })).not.toThrow();
		expect(productFields()).not.toBe(productFields());
		expect(productFields()[3]).not.toBe(productFields()[3]);
	});
});

describe('ordersCollection', () => {
	it('is a collection named orders that passes defineConfig', () => {
		const orders = ordersCollection();
		expect(orders.slug).toBe('orders');
		expect(() => defineConfig({ collections: [orders] })).not.toThrow();
		const names = orders.fields.map((f) => f.name);
		for (const name of ['state', 'checkout', 'email', 'lines', 'total', 'refunded', 'note', 'visitor', 'paymentIntent'])
			expect(names, name).toContain(name);
		// `status` belongs to drafts and published entries
		expect(names).not.toContain('status');
		expect(orders.fields.find((f) => f.name === 'state')).toMatchObject({
			type: 'select',
			required: true,
			options: [{ value: 'paid' }, { value: 'fulfilled' }, { value: 'refunded' }, { value: 'cancelled' }],
		});
		expect(orders.fields.find((f) => f.name === 'checkout')).toMatchObject({
			type: 'text',
			unique: true,
			required: true,
		});
	});

	it('is for admins alone, and never public', async () => {
		const { access } = ordersCollection();
		expect(access?.read).not.toBe('public');
		const admin = { user: { id: '1', email: 'a@example.com', role: 'admin' }, visitor: null, key: null, site: null };
		const editor = { ...admin, user: { ...admin.user, role: 'editor' } };
		const anonymous = { ...admin, user: null };
		const visitor = {
			...anonymous,
			visitor: { id: 'v', email: 'v@example.com', verified: true, profile: {} },
		};
		const key = { ...anonymous, key: { name: 'k', access: 'write' as const } };
		const doc = { id: 'x' };
		for (const rule of ['read', 'create', 'update', 'delete', 'publish'] as const) {
			const check = access?.[rule] as (args: object) => boolean | Promise<boolean>;
			expect(await check({ ...admin, doc, data: {} }), rule).toBe(true);
			for (const other of [editor, anonymous, visitor, key])
				expect(await check({ ...other, doc, data: {} }), rule).toBe(false);
		}
	});

	it('takes a slug, a currency, access and fields of your own', () => {
		const orders = ordersCollection({
			slug: 'purchases',
			currency: 'USD',
			access: { read: () => true },
			fields: [{ name: 'gift', type: 'boolean' }],
		});
		expect(orders.slug).toBe('purchases');
		expect(orders.fields.at(-1)?.name).toBe('gift');
		expect(orders.fields.find((f) => f.name === 'total')).toMatchObject({ currency: 'USD' });
		expect(Object.keys(orders.access ?? {})).toEqual(['read']);
		expect(() => defineConfig({ collections: [orders] })).not.toThrow();
	});
});

describe('shop in the config', () => {
	it('accepts the products and orders made by the helpers', () => {
		expect(() => build()).not.toThrow();
	});

	it('accepts every option, and fixed currencies that match', () => {
		const email = { from: 'shop@example.com', smtp: { host: 'smtp.example.com' } } as unknown as Config['email'];
		expect(() =>
			defineConfig({
				collections: [products(productFields({ currency: 'EUR' })), ordersCollection({ currency: 'EUR' })],
				email,
				shop: shop({
					stripe: { secretKeyEnv: 'MY_KEY', webhookSecretEnv: 'MY_HOOK' },
					notify: ['owner@example.com', 'second@example.com'],
					confirmation: true,
					tax: true,
					shipping: { countries: ['DE', 'FR'] },
					maxPerCustomer: 2,
				}),
			}),
		).not.toThrow();
	});

	it('names the environment variables of the Stripe keys, with defaults', () => {
		expect(shopSecretKeyEnv(shop())).toBe('STRIPE_SECRET_KEY');
		expect(shopWebhookSecretEnv(shop())).toBe('STRIPE_WEBHOOK_SECRET');
		const own = shop({ stripe: { secretKeyEnv: 'A_KEY', webhookSecretEnv: 'A_HOOK' } });
		expect(shopSecretKeyEnv(own)).toBe('A_KEY');
		expect(shopWebhookSecretEnv(own)).toBe('A_HOOK');
	});

	it('makes shop a reserved collection slug and endpoint path', () => {
		expect(() => defineConfig({ collections: [{ slug: 'shop', fields: [{ name: 'a', type: 'text' }] }] })).toThrow(
			'the slug is reserved',
		);
		expect(() =>
			defineConfig({
				collections: [],
				endpoints: [{ method: 'GET', path: '/shop', handler: () => 1 }],
			}),
		).toThrow('the path must start with a name');
	});

	describe('refuses', () => {
		const refuses = (over: Record<string, unknown>, message: string, extra: Partial<Config> = {}) =>
			expect(() => build({ shop: shop(over), ...extra })).toThrow(message);

		it('a shop that is not an object, and unknown options', () => {
			expect(() => build({ shop: 'yes' as unknown as ShopConfig })).toThrow('shop must be an object');
			refuses({ tip: 1 }, 'unknown option "tip"');
		});

		it('a currency that is not three capital letters', () => {
			for (const currency of ['eur', 'EURO', 'EU', 5, undefined])
				refuses({ currency }, 'shop.currency must be a code of three capital letters');
		});

		it('products and orders that are missing, unknown, the same, or a single entry', () => {
			refuses({ products: undefined }, 'shop.products must be the slug of a collection');
			refuses({ orders: 3 }, 'shop.orders must be the slug of a collection');
			refuses({ products: 'goods' }, 'shop.products: there is no collection "goods"');
			refuses({ orders: 'sales' }, 'shop.orders: there is no collection "sales"');
			refuses({ orders: 'products' }, 'shop.products and shop.orders need two different collections');
			expect(() =>
				defineConfig({
					collections: [{ ...products(), single: true }, ordersCollection()],
					shop: shop(),
				}),
			).toThrow('has a single entry');
		});

		it('a products collection without a required money price', () => {
			expect(without('products', 'price')).toThrow('needs a money field named "price"');
			expect(without('products', 'price', (f) => ({ ...f, required: false }))).toThrow('"price" must be required');
			expect(without('products', 'price', () => ({ name: 'price', type: 'number', required: true }))).toThrow(
				'field "price" must be a money field',
			);
			expect(without('products', 'price', (f) => ({ ...f, currency: 'USD' }) as Field)).toThrow(
				'is in USD, but shop.currency is EUR',
			);
		});

		it('a sku, stock or variants that do not fit', () => {
			expect(without('products', 'sku', () => ({ name: 'sku', type: 'number' }))).toThrow('"sku" must be a text field');
			expect(without('products', 'stock', () => ({ name: 'stock', type: 'text' }))).toThrow(
				'"stock" must be a number field',
			);
			expect(without('products', 'stock', () => ({ name: 'stock', type: 'number' }))).toThrow('needs min: 0');
			expect(without('products', 'stock', () => ({ name: 'stock', type: 'number', min: -1 }))).toThrow('needs min: 0');
			expect(without('products', 'variants', () => ({ name: 'variants', type: 'text' }))).toThrow(
				'"variants" must be an array field',
			);
			expect(
				without('products', 'variants', () => ({
					name: 'variants',
					type: 'array',
					fields: [{ name: 'size', type: 'text' }],
				})),
			).toThrow('variants need a text field "name"');
			expect(
				without('products', 'variants', () => ({
					name: 'variants',
					type: 'array',
					fields: [
						{ name: 'name', type: 'text' },
						{ name: 'price', type: 'number' },
					],
				})),
			).toThrow('"price" must be a money field');
			expect(
				without('products', 'variants', () => ({
					name: 'variants',
					type: 'array',
					fields: [
						{ name: 'name', type: 'text' },
						{ name: 'price', type: 'money', currency: 'GBP' },
					],
				})),
			).toThrow('"price" is in GBP, but shop.currency is EUR');
		});

		it('an orders collection that lacks what the shop writes', () => {
			for (const name of ['state', 'checkout', 'email', 'lines', 'total', 'refunded'])
				expect(without('orders', name), name).toThrow(`needs a`);
			expect(without('orders', 'state')).toThrow('needs a select field named "state"');
			expect(without('orders', 'checkout', (f) => ({ ...f, unique: false }))).toThrow('"checkout" must be unique');
			expect(without('orders', 'checkout', () => ({ name: 'checkout', type: 'email', unique: true }))).toThrow(
				'"checkout" must be a text field',
			);
			expect(without('orders', 'total', () => ({ name: 'total', type: 'number' }))).toThrow(
				'"total" must be a money field',
			);
			expect(without('orders', 'refunded', (f) => ({ ...f, currency: 'USD' }) as Field)).toThrow(
				'is in USD, but shop.currency is EUR',
			);
			expect(
				without('orders', 'state', () => ({ name: 'state', type: 'select', options: [{ value: 'paid' }] })),
			).toThrow('missing: fulfilled, refunded, cancelled');
		});

		it('an orders collection anyone can read', () => {
			expect(() =>
				defineConfig({
					collections: [products(), ordersCollection({ access: { read: 'public' } })],
					shop: shop(),
				}),
			).toThrow("can't have access.read: 'public'");
		});

		it('fields of the shop that are localized', () => {
			const localization = { locales: ['en', 'bg'] };
			expect(() =>
				defineConfig({
					localization,
					collections: [
						products(productFields().map((f) => (f.name === 'sku' ? ({ ...f, localized: true } as Field) : f))),
						ordersCollection(),
					],
					shop: shop(),
				}),
			).toThrow("can't be localized");
		});

		it('successUrl and cancelUrl that are not absolute http(s) addresses', () => {
			for (const key of ['successUrl', 'cancelUrl'])
				for (const bad of [
					'/thanks',
					'thanks',
					'ftp://example.com/',
					'javascript:alert(1)',
					'https://u:p@example.com/',
					'',
					5,
					undefined,
				])
					refuses({ [key]: bad }, `shop.${key} must be an absolute http or https address`);
			expect(() => build({ shop: shop({ successUrl: 'http://localhost:5173/thanks?paid=1' }) })).not.toThrow();
		});

		it('a {locale} in successUrl or cancelUrl when the content has no locales', () => {
			for (const key of ['successUrl', 'cancelUrl'])
				refuses(
					{ [key]: 'https://example.com/{locale}/thanks' },
					`shop.${key} has {locale}, but the config has no localization`,
				);
			expect(() =>
				build({
					localization: { locales: ['en', 'es'] },
					shop: shop({
						successUrl: 'https://example.com/{locale}/thanks',
						cancelUrl: 'https://example.com/{locale}/cart',
					}),
				}),
			).not.toThrow();
		});

		it('notify that is not a list of emails, or that has nowhere to send from', () => {
			const email = { from: 'shop@example.com', smtp: { host: 'smtp.example.com' } } as unknown as Config['email'];
			refuses({ notify: 'owner@example.com' }, 'shop.notify must be a list', { email });
			refuses({ notify: ['not an email'] }, '"not an email" is not an email address', { email });
			refuses({ notify: [5] }, 'is not an email address', { email });
			refuses({ notify: Array.from({ length: 21 }, (_, i) => `a${i}@example.com`) }, 'at most 20', { email });
			refuses({ notify: ['owner@example.com'] }, 'shop.notify needs email in the config');
			expect(() => build({ shop: shop({ notify: [] }) })).not.toThrow();
		});

		it('confirmation, tax and shipping that do not fit', () => {
			refuses({ confirmation: 'yes' }, 'shop.confirmation must be true or false');
			refuses({ tax: 1 }, 'shop.tax must be true or false');
			refuses({ confirmation: true }, 'shop.confirmation needs email');
			refuses({ shipping: { countries: [] } }, 'shop.shipping.countries must list at least one country');
			refuses({ shipping: {} }, 'shop.shipping.countries must list at least one country');
			refuses({ shipping: { countries: ['de'] } }, '"de" must be a code of two capital letters');
			refuses({ shipping: { countries: ['DE', 'DE'] } }, 'lists a country twice');
			expect(() => build({ shop: shop({ confirmation: false, tax: false }) })).not.toThrow();
		});

		it('a maxPerCustomer that is not a whole number from 1 to 10000', () => {
			for (const maxPerCustomer of [0, -1, 1.5, '2', 10_001, null, true])
				refuses({ maxPerCustomer }, 'shop.maxPerCustomer must be a whole number from 1 to 10000');
			expect(() => build({ shop: shop({ maxPerCustomer: 1 }) })).not.toThrow();
			expect(() => build({ shop: shop({ maxPerCustomer: 10_000 }) })).not.toThrow();
		});

		it('keys in the config, and bad variable names', () => {
			refuses({ stripe: { secretKey: 'sk_live_123' } }, 'unknown option "secretKey"');
			refuses({ stripe: { webhookSecret: 'whsec_123' } }, 'unknown option "webhookSecret"');
			refuses({ stripe: { secretKeyEnv: 'sk_live_123' } }, 'must be the name of an environment variable');
			refuses({ stripe: { webhookSecretEnv: 5 } }, 'must be the name of an environment variable');
			refuses({ stripe: 'sk_live_123' }, 'shop.stripe must be an object');
			refuses({ stripe: { secretKeyEnv: 'SAME', webhookSecretEnv: 'SAME' } }, 'two different variables');
			refuses({ stripe: { secretKeyEnv: 'STRIPE_WEBHOOK_SECRET' } }, 'two different variables');
		});

		it('names such as constructor and __proto__ in place of a collection', () => {
			refuses({ products: 'constructor' }, 'there is no collection "constructor"');
			refuses({ orders: '__proto__' }, 'there is no collection "__proto__"');
			refuses({ __proto__x: 1 }, 'unknown option');
		});
	});
});

describe('digital downloads', () => {
	const sold = (change: (f: Field) => Field = (f) => f) =>
		products(productFields({ downloads: true }).map((f) => (f.name === 'downloads' ? change(f) : f)));
	const withDownloads = (fields: Collection, downloads?: unknown) =>
		defineConfig({
			collections: [fields, ordersCollection()],
			shop: shop(downloads === undefined ? {} : { downloads }),
		});

	it('adds a field of private files that only signed-in users read', () => {
		expect(productFields().map((f) => f.name)).not.toContain('downloads');
		const field = productFields({ downloads: true }).at(-1);
		expect(field).toMatchObject({ name: 'downloads', type: 'upload', many: true, private: true });
		const read = field?.access?.read;
		expect(typeof read).toBe('function');
		if (typeof read !== 'function') return;
		expect(read({ user: null } as never)).toBe(false);
		expect(read({ user: { id: 'u1', role: 'editor' } } as never)).toBe(true);
	});

	it('takes days and times, within limits, only with the field', () => {
		expect(() => withDownloads(sold())).not.toThrow();
		expect(() => withDownloads(sold(), { days: 30, times: 3 })).not.toThrow();
		expect(() => withDownloads(sold(), {})).not.toThrow();
		expect(() => withDownloads(products(), { days: 30 })).toThrow('has no "downloads" field');
		expect(() => withDownloads(sold(), 7)).toThrow('shop.downloads must be an object');
		expect(() => withDownloads(sold(), { hours: 2 })).toThrow('unknown option "hours"');
		for (const days of [0, -1, 1.5, 366, '7', null])
			expect(() => withDownloads(sold(), { days }), String(days)).toThrow(
				'shop.downloads.days must be a whole number from 1 to 365',
			);
		for (const times of [0, 2.5, 1001, Number.POSITIVE_INFINITY])
			expect(() => withDownloads(sold(), { times }), String(times)).toThrow(
				'shop.downloads.times must be a whole number from 1 to 1000',
			);
	});

	it('refuses a downloads field that would give the files away', () => {
		const at = 'field "downloads"';
		expect(() => withDownloads(sold((f) => ({ ...f, private: undefined }) as Field))).toThrow(
			`${at} must be an upload field with many: true and private: true`,
		);
		expect(() => withDownloads(sold((f) => ({ ...f, many: false }) as Field))).toThrow(`${at} must be an upload field`);
		expect(() => withDownloads(sold(() => ({ name: 'downloads', type: 'text' })))).toThrow(
			`${at} must be an upload field`,
		);
		expect(() =>
			defineConfig({
				localization: { locales: ['en', 'bg'] },
				collections: [sold((f) => ({ ...f, localized: true })), ordersCollection()],
				shop: shop(),
			}),
		).toThrow(`${at} can't be localized`);
		// without a rule of its own, `depth` would hand the files to every signed-in reader of a product
		expect(() => withDownloads(sold((f) => ({ ...f, access: undefined })))).toThrow(`${at} needs an access.read rule`);
		expect(() => withDownloads(sold((f) => ({ ...f, access: { update: () => true } })))).toThrow(
			`${at} needs an access.read rule`,
		);
	});
});
