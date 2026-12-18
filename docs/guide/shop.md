# Shop

Sell a few dozen products, digital goods or a studio's prints from the same install as your content, without a
separate commerce service. Products and orders are ordinary collections, with drafts, versions, media, access
rules and webhooks. Customers pay on a page Stripe hosts (Stripe Checkout), so card data never reaches brace-cms
and your site stays at the lowest PCI level.

It is deliberately small. There are no server-side carts, discount codes, subscriptions, several currencies at once
or marketplaces, and Stripe is the only provider. If you need those, use Medusa, Saleor, Vendure or Shopify. Your
site stays responsible for its legal duties, such as withdrawal rights, invoices and keeping order records.

> **What exists now.** The configuration, the `productFields()` and `ordersCollection()` helpers, and the checks
> described below. Checkout (`POST /api/shop/checkout`), the Stripe webhook that makes orders, stock reservation,
> refunds and the emails come in the next steps; the sections on them say what they will do, and are marked.

## Turn it on

Make a products collection and an orders collection, and name them in `shop`:

```ts
import { defineConfig, ordersCollection, productFields } from '@brace-cms/cms';

export default defineConfig({
	collections: [
		{
			slug: 'products',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'photos', type: 'upload', many: true, mimeTypes: ['image/*'] },
				{ name: 'description', type: 'richText' },
				...productFields({ currency: 'EUR' }),
			],
		},
		ordersCollection({ currency: 'EUR' }),
	],
	shop: {
		products: 'products',
		orders: 'orders',
		currency: 'EUR',
		successUrl: 'https://example.com/thanks',
		cancelUrl: 'https://example.com/cart',
	},
});
```

| Property | |
|---|---|
| `products` | The slug of the products collection. |
| `orders` | The slug of the orders collection. A different collection from the products. |
| `currency` | The one currency the shop sells in, three capital letters, such as `EUR`. |
| `stripe` | The environment variables that hold the keys, `{ secretKeyEnv, webhookSecretEnv }`. Default: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. |
| `successUrl`, `cancelUrl` | Pages of your site that Stripe sends the customer back to. Absolute `http` or `https` addresses. |
| `notify` | Addresses that get a notice of every new order. At most 20. Needs `email`. |
| `confirmation` | Email the customer a confirmation. Default: yes when `email` is in the config. `true` needs `email`. |
| `tax` | Let Stripe Tax add tax. Default: false. |
| `shipping` | `{ countries: ['DE', 'FR'] }`: ask for a shipping address in these countries (two capital letters). |

`defineConfig` stops with a message that names the problem when the shop does not fit: the collections do not
exist or are the same, the products have no required `money` field `price`, or one in another currency than
`shop.currency`, the orders lack a field the shop writes, an address is not absolute, and so on. `shop` is a
reserved collection slug, since `/api/shop` is the shop's.

### The Stripe keys

The keys are never in the config, which goes into git. `shop.stripe` names the environment variables that hold
them, as `ai.apiKeyEnv` does for the AI key. With a `shop` in the config the server will not start without both,
and says which one is missing. `shop.stripe.secretKey` is refused, so a key cannot be committed by accident.

```
STRIPE_SECRET_KEY=sk_live_...        # opens checkouts and makes refunds
STRIPE_WEBHOOK_SECRET=whsec_...      # checks that a webhook comes from Stripe
```

Both are listed as secrets under `GET /api/configuration/environment`, and so in `brace-cms doctor` and `brace-cms
config diff`: whether they are set, never their value.

## Products

`productFields()` gives the fields a product needs, to put next to your own (title, photos, description):

| Field | Type | |
|---|---|---|
| `price` | `money`, required, not below 0 | In the smallest unit, such as cents. |
| `sku` | `text`, unique | Optional. |
| `stock` | `number`, a whole number of 0 or more | Empty means not counted: as many as you like. |
| `variants` | rows of `name`, `sku`, `price`, `stock` | Sizes or colours. A variant without a `price` costs the product's price, and one without `stock` is not counted. |

`productFields({ currency: 'EUR' })` fixes the currency of every price, so the admin asks for the amount only.
The shop checks that `price` is a required `money` field, in `shop.currency` when it has a fixed one, that `sku`
is text, that `stock` is a number with `min: 0`, and that `variants`, when there, is an array with a text `name`.
Prices are read from the database when the customer pays, never from the request. A price of 0 or less can't be
sold.

## Orders

`ordersCollection()` returns a collection to put in `collections`:

| Field | Type | |
|---|---|---|
| `state` | `select` | `paid`, `fulfilled`, `refunded` or `cancelled`. (`status` is taken by drafts and published entries.) |
| `checkout` | `text`, unique | The id of the Stripe Checkout session. Being unique, it makes an order twice from one payment impossible. |
| `paymentIntent` | `text` | Stripe's payment, used for refunds. |
| `email`, `name` | `email`, `text` | The customer. |
| `visitor` | `text` | The id of the signed-in [visitor](visitors.md), when there was one. |
| `shippingAddress` | `json` | When the shop asks for one. |
| `lines` | rows | `product` (the entry id), `title`, `sku`, `variant`, `quantity`, `unit` and `total` (money). Copies, so an order stays true when the product changes. |
| `total` | `money` | What was charged. |
| `tax`, `shippingCost` | `money` | What Stripe added, when it did. |
| `refunded` | `money` | What has been given back so far. |
| `note` | `textarea` | For the shop owner. |

Options: `slug` (default `orders`), `currency`, `access`, and `fields` to add your own after these. The shop
checks that `state` has the four options, that `checkout` is unique, and that `email`, `lines`, `total` and
`refunded` are there with the right types.

### Who can see orders

Only admins read, create, change or delete orders: an order holds a customer's address. Editors, authors, API keys,
visitors and anonymous requests are refused, in lists, searches, filters, versions and exports alike. Giving the
orders collection `access.read: 'public'` is refused by `defineConfig`. To let a role of your own work orders, pass
`access` to `ordersCollection()`; the rules you give replace these.

### States

| State | Means |
|---|---|
| `paid` | Stripe has taken the payment. Every order starts here. |
| `fulfilled` | You have shipped it, or delivered the goods. Set by hand in the admin. |
| `refunded` | Given back in full. A part refund keeps the state and raises `refunded`. |
| `cancelled` | Stopped before it was fulfilled. |

**Coming in the next steps.** An order is made only from Stripe's signed webhook, never from the page the browser
returns to, so it can't be forged or lost by a closed tab. Refunds are started in the admin and made through
Stripe, and every change is in the audit log.

## Checkout (coming in the next steps)

`POST /api/shop/checkout` will take a list of products (and variants) and quantities, read the prices from the
database, reserve the stock in one SQLite transaction and answer with the address of a Stripe Checkout session.
Stock is released when the session expires or is cancelled. Guest checkout, or as a signed-in visitor.

## What is left to Stripe

- **Cards.** Stripe's page takes the card, 3-D Secure, Apple Pay and Google Pay. brace-cms never sees a card number.
- **Tax.** `tax: true` asks Stripe Tax to work it out. There are no tax tables here.
- **Shipping.** `shipping.countries` asks Stripe to collect an address in those countries. Rates are set in Stripe.
- **Receipts and invoices.** Stripe can send receipts. Invoice numbering is yours to do.
