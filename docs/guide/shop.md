# Shop

Sell a few dozen products, digital goods or a studio's prints from the same install as your content, without a
separate commerce service. Products and orders are ordinary collections, with drafts, versions, media, access
rules and webhooks. Customers pay on a page Stripe hosts (Stripe Checkout), so card data never reaches brace-cms
and your site stays at the lowest PCI level.

It is deliberately small. There are no server-side carts, discount codes, subscriptions, several currencies at once
or marketplaces, and Stripe is the only provider. If you need those, use Medusa, Saleor, Vendure or Shopify. Your
site stays responsible for its legal duties, such as withdrawal rights, invoices and keeping order records.

> **What exists now.** The configuration, the `productFields()` and `ordersCollection()` helpers, the checks
> described below, checkout with stock reservation (`POST /api/shop/checkout`) and the Stripe webhook that makes
> orders, takes the stock, records refunds made in Stripe and sends the emails (`POST /api/shop/stripe`). Refunding
> and cancelling from the admin come in the next steps; the sections on them say what they will do, and are marked.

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

An order is made only from Stripe's signed webhook, never from the page the browser returns to, so it can't be
forged or lost by a closed tab (see [the Stripe webhook](#the-stripe-webhook)). A refund made in Stripe's dashboard
raises `refunded` and, when it is all of it, sets `refunded`.

**Coming in the next steps.** Refunds started in the admin and made through Stripe, and cancelling with the stock
put back.

## Checkout

`POST /api/shop/checkout` takes the products (and variants) and how many of each, reads the prices from the
database, reserves the stock and answers with the address of a Stripe Checkout page. Send the customer there. A
guest needs no account; a signed-in [visitor](visitors.md) sends their token, and the checkout is theirs.

```js
const res = await fetch('https://cms.example.com/api/shop/checkout', {
	method: 'POST',
	headers: { 'content-type': 'application/json' }, // and `authorization: Bearer <visitor token>` when signed in
	body: JSON.stringify({
		items: [
			{ product: '6f1c…', quantity: 2 },
			{ product: '93ab…', variant: 'L', quantity: 1 },
		],
		email: 'buyer@example.com', // optional: Stripe asks for it when it is not given
	}),
});
if (res.status === 201) location.href = (await res.json()).url;
```

The body has `items`, 1 to 20 lines of `product` (the entry's id), `variant` (the variant's `name`, when the
product has variants) and `quantity` (a whole number from 1 to 99), and an optional `email`. Anything else is
refused, a price, a total, a currency or a title among them: those come from the database alone. A product and
variant appears once; send one line with the quantity. A product that has variants is bought as one of them.

**What is sold.** The published copy of a product, as `GET /api/<products>/:id` gives it to the caller: never a
draft, a change saved but not published, an unpublished or a deleted product, nor one of another site. The
products collection's `access.read` applies to the caller (anonymous, a visitor, an API key or a user), and so do
the field rules: a product whose price, title or variants the caller may not read can't be bought, and is answered
as not found. Most shops give the products `access.read: 'public'`. A variant without a price costs the product's.
A price must be above 0 and in `shop.currency`.

**Stock.** In one SQLite transaction, the stock of each counted line (`stock` not empty) is compared with what open
checkouts hold, and held for this one for 35 minutes. The stock itself is not lowered: the webhook does that when
Stripe says the order is paid. The Stripe session ends after 31 minutes (Stripe's least is 30), so it can't be paid
for once its stock is free again. A product or variant whose `stock` is empty is not counted and holds nothing. An
expired checkout frees its stock; so does one Stripe refused to open.

**The page Stripe sends back to.** `successUrl` gets `?session_id={CHECKOUT_SESSION_ID}` (or `&session_id=…`), which
Stripe fills in with its session id, the `checkout` of the order to come. To place it yourself, put
`{CHECKOUT_SESSION_ID}` in `successUrl`, such as `https://example.com/thanks/{CHECKOUT_SESSION_ID}`, and it is left
as it is. That page only thanks the customer: the order is made from the webhook, never from it.

**What Stripe is sent.** For each line the name (the product's title, and the variant's name), the price and the
quantity, in `shop.currency`; the `email`, or the signed-in visitor's; the addresses; the session's end; the
checkout's id as `client_reference_id`, `metadata.checkout` and the `Idempotency-Key`; the countries of
`shop.shipping` and Stripe Tax when `shop.tax`. The secret key goes in the `Authorization` header only, never in an
answer or a log line.

### Answers

| Status | Body | When |
|---|---|---|
| `201` | `{ id, url }` | The checkout is open: `id` is ours, `url` the Stripe page. |
| `400` | `{ error: 'invalid', issues }` | The body is wrong; `issues` names each place, such as `items.0.quantity`. Also for a product with variants bought without one. |
| `400` | `{ error: 'invalid_json' }` | The body isn't JSON. |
| `404` | `{ error: 'not_found', item }` | Line `item` (from 0) names no product or variant the caller may buy. |
| `409` | `{ error: 'out_of_stock', item, product, variant? }` | Not enough left of that line. |
| `413` | `{ error: 'too_large' }` | The body is over 16 KB. |
| `415` | `{ error: 'unsupported_media_type' }` | Not sent as `application/json`. |
| `422` | `{ error: 'not_for_sale', item }` | That line has no price above 0 in the shop's currency, or two variants of the name. |
| `422` | `{ error: 'total_too_large' }` | More than Stripe takes in one payment (99,999,999 in the smallest unit). |
| `429` | `{ error: 'too_many' }` | 10 tries in 10 minutes from one address. `Retry-After` says when to try again. |
| `429` | `{ error: 'too_many_pending' }` | 5 open checkouts from this address or visitor, or 500 open in all. `Retry-After` says when the first ends. |
| `502` | `{ error: 'payment_provider_error' }` | Stripe could not be reached or refused; the server's log says why. Nothing is held. |

**Limits on strangers.** A checkout holds stock, so how many a stranger can open is capped: 10 tries per address in
10 minutes, 5 open checkouts per address and per signed-in visitor, and 500 open in all. An API key or a user's
session is not counted per address, as a site's own server may call for many customers: such a site calls with an
API key that may read the products. Send the request from a browser only with your site in `cors.origins`; the body
must be JSON, so another site's page can't send it without that.

Each checkout that opens is in the audit log as `shop.checkout`, with Stripe's session id and the total. The address
of a guest is kept with the checkout only while it is open.

There is no OpenAPI description of `/api/shop`.

## The Stripe webhook

Stripe tells the shop that a customer paid by calling `POST /api/shop/stripe`. Without it there are no orders.

**Set it up.** In Stripe's dashboard, under Developers → Webhooks, add an endpoint with the address
`https://<your cms>/api/shop/stripe` and these events:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`
- `charge.refunded`

Put the endpoint's signing secret (`whsec_...`) in `STRIPE_WEBHOOK_SECRET`. A live key (`sk_live_`, `rk_live_`) takes
live events only, a test key (`sk_test_`, `rk_test_`) test events only; give each mode its own endpoint and secret.
Other events are answered `200` and ignored, so subscribing to more does no harm.

To try it on your computer, with test keys, let the Stripe CLI forward the events:

```
stripe listen --forward-to localhost:4000/api/shop/stripe
```

It prints a `whsec_...` secret for that session: use it as `STRIPE_WEBHOOK_SECRET` while you test.
`stripe trigger checkout.session.completed` sends an event of a session that isn't one of yours, which is answered
`200` and ignored; to make an order, check out on your site and pay with a test card such as `4242 4242 4242 4242`.

**Nothing is believed before the signature.** The request body is read once, as bytes, at most 512 KB (`413`
above). The `Stripe-Signature` header (`t=<time>,v1=<signature>`, several `v1` while a secret is being rolled) must
hold an HMAC-SHA256 of `<time>.<body>` with the secret, compared in constant time, and the time must be within 5
minutes of the server's clock either way. Anything else, or no secret set, is answered `400 { error:
'invalid_signature' }` and nothing of the body is read. An event whose `livemode` is not the key's is `400` too, as
is a signed body that isn't JSON or has no `type`. A signed event the shop can't use (a session it doesn't know, a
field missing) is answered `200` so that Stripe stops sending it. A failure of the server's own (the database) is
`500`, and Stripe tries again, for up to three days.

### What each event does

| Event | Does |
|---|---|
| `checkout.session.completed` | When `payment_status` is `paid` (or `no_payment_required`): makes the order. When it is `unpaid`, a payment method that takes days (such as a bank debit): nothing yet. |
| `checkout.session.async_payment_succeeded` | Makes the order of such a payment, once it is paid. |
| `checkout.session.async_payment_failed` | The checkout is `failed`, its stock free again. No order. |
| `checkout.session.expired` | The checkout is `expired`, its stock free at once rather than after 35 minutes. No order. |
| `charge.refunded` | The order's `refunded` becomes the charge's `amount_refunded`: only ever up, never above the order's `total`. When that is all of it, `state` becomes `refunded` (a `cancelled` order stays `cancelled`). A payment the shop doesn't know is ignored. |

**The order.** In one SQLite transaction the order is written and published, the stock taken and the checkout
marked completed, with the payment and the order's id; then its reservation is gone. Stripe sends an event more than
once, and sometimes twice at the same time: the second finds the checkout completed and makes nothing, and the
order's unique `checkout` is a second guard. The order holds `state: 'paid'`, the session as `checkout`,
`paymentIntent`, the customer's `email` (Stripe's, else the one given at checkout) and `name`, `visitor` when a
visitor checked out, `shippingAddress` (what Stripe collected for shipping), the `lines` as the checkout priced
them, `total` (what Stripe charged, tax and shipping in), `tax` and `shippingCost` when Stripe added them, and
`refunded` 0. It is written as an editor's save is: with its versions, `beforeChange` and `afterChange` hooks, the
`entry.publish` webhook, automations (`entry.created`, `entry.published`) and realtime events. It is in the audit
log as `shop.order`, by "Stripe", with the checkout, the session and the total. The order is made from the checkout
the customer was priced at, never from the request of the page Stripe sends them back to.

**The stock.** Each line whose stock is counted takes its quantity off the product, or off the variant's row it was
bought as, in the published copy and in the draft alike: a change saved but not published keeps its own stock,
less what was sold, and stays unpublished. The product's revision goes up, its live copy is purged from the CDN and
the `entry.publish` webhook fires for it, as the live copy changed. Stock never goes below 0. A payment that comes
after its reservation ended (a late webhook, a slow bank debit) still makes the order, since the money was taken;
when the stock is short by then, it is set to 0, the order's `note` says `Oversold: <title> short by <n>`, the
owner's notice says so, and so does the server's log. Refund it or find more.

**When the amount differs.** The order is made all the same, as the money was taken, but when Stripe's subtotal or
currency is not the checkout's (which only a change in Stripe's dashboard or a fault can cause), its `note` says
`Amount mismatch: ...`, the owner's notice and the server's log say it too, and `total` is what Stripe charged. A
discount Stripe applied is noted as well.

**When a write is refused.** When a `beforeChange` hook of the products refuses the stock, the order is made without
it and its note says `Stock not taken`. When the order doesn't pass the orders collection's own checks (a required
field of your own), it is saved as it is and its note names the fields. When an `afterChange` hook of the orders
fails and undoes the order, the checkout is put back as it was and the answer is `500`, so Stripe tries again.

### Emails

With `email` in the config, every new order sends:

- **A confirmation to the customer**, unless `shop.confirmation` is `false`: the lines with their amounts, shipping,
  tax and the total. Nothing the customer typed (a name, an address) goes into it.
- **A notice to `shop.notify`**: the order's id, the customer's email (as `Reply-To`) and name, where to ship, the
  lines, the total, and anything the order needs a look for.

Both are plain text. An address with a line break or other characters that don't belong in one is not used, and
the name and address are put on one line, without control characters. A mail server that fails never fails the
webhook: the order is kept, the mail is tried twice more, and a failure is in the log and the audit log
(`email.failed`).

## What is left to Stripe

- **Cards.** Stripe's page takes the card, 3-D Secure, Apple Pay and Google Pay. brace-cms never sees a card number.
- **Tax.** `tax: true` asks Stripe Tax to work it out. There are no tax tables here.
- **Shipping.** `shipping.countries` asks Stripe to collect an address in those countries. Rates are set in Stripe.
- **Receipts and invoices.** Stripe can send receipts. Invoice numbering is yours to do.
