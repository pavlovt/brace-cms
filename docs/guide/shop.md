# Shop

Sell a few dozen products, digital goods or a studio's prints from the same install as your content, without a
separate commerce service. Products and orders are ordinary collections, with drafts, versions, media, access
rules and webhooks. Customers pay on a page Stripe hosts (Stripe Checkout), so card data never reaches brace-cms
and your site stays at the lowest PCI level.

It is deliberately small. There are no server-side carts, discount codes, subscriptions, several currencies at once
or marketplaces, and Stripe is the only provider (see [what is not included](#what-is-not-included)). If you need
those, use Medusa, Saleor, Vendure or Shopify. Your site stays responsible for its legal duties, such as withdrawal
rights, invoices and keeping order records.

It is built into brace-cms (since 0.40 complete), behind `shop` in the config: the `productFields()` and
`ordersCollection()` helpers, checkout with stock reservation (`POST /api/shop/checkout`), the Stripe webhook that
makes orders, takes the stock, records refunds made in Stripe and sends the emails (`POST /api/shop/stripe`), refunds
and cancelling from the admin and the API, a visitor's list of their own orders, and their part in a visitor's data
export and account deletion. What it guards against, and what is left to you, is in
[Security](security.md#the-shop).

A complete example, with a bilingual coffee shop, a blog and content pages, built four times (SvelteKit, Next.js,
Nuxt and Angular) on one backend, is in [`examples/store`](https://github.com/pavlovt/brace-cms/tree/main/examples/store).

### Setting up, step by step

1. Put a products and an orders collection and `shop` in the config, as below, and publish a product or two with a
   price (and `stock`, if you count it).
2. In Stripe's dashboard, take the secret key (`sk_test_...` while you try it) and put it in `STRIPE_SECRET_KEY` on
   the server, never in the config or in a page's code.
3. Add the webhook endpoint `https://<your cms>/api/shop/stripe` with the [five events](#the-stripe-webhook), and put
   its signing secret in `STRIPE_WEBHOOK_SECRET`. Restart the server; it won't start with a key missing.
4. Add `cors.origins` for your site, and `trustProxy` when the server is behind a proxy or a CDN (see
   [Limits on strangers](#answers)).
5. On your site, send the cart to [`POST /api/shop/checkout`](#checkout) and the customer to the `url` it answers;
   make the `successUrl` page thank them, and nothing more.
6. Pay with a test card (`4242 4242 4242 4242`): the order appears under Orders in the admin, the stock goes down,
   and the emails go out when `email` is set.
7. To go live, swap in the live key and the live endpoint's secret: a live key takes live events only.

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
| `successUrl`, `cancelUrl` | Pages of your site that Stripe sends the customer back to. Absolute `http` or `https` addresses. With `localization`, `{locale}` in them is the customer's language, see [languages](#languages). |
| `notify` | Addresses that get a notice of every new order. At most 20. Needs `email`. |
| `confirmation` | Email the customer a confirmation. Default: yes when `email` is in the config. `true` needs `email`. |
| `tax` | Let Stripe Tax add tax. Default: false. |
| `shipping` | `{ countries: ['DE', 'FR'] }`: ask for a shipping address in these countries (two capital letters). |
| `downloads` | `{ days, times }` for products with files to download: how long the emailed links work (7 days) and how often an order may download each file (10). See [Digital downloads](#digital-downloads). |
| `maxPerCustomer` | How many of one product or variant whose stock is counted one customer may hold in their open checkouts at once: a whole number from 1 to 10000. Default: 10. See [Limits on strangers](#answers). |

`defineConfig` stops with a message that names the problem when the shop does not fit: the collections do not
exist or are the same, the products have no required `money` field `price`, or one in another currency than
`shop.currency`, the orders lack a field the shop writes, an address is not absolute, and so on. `shop` is a
reserved collection slug, since `/api/shop` is the shop's.

### The Stripe keys

The keys are never in the config, which goes into git. `shop.stripe` names the environment variables that hold
them, as `ai.apiKeyEnv` does for the AI key. With a `shop` in the config the server will not start without both,
and says which one is missing. `shop.stripe.secretKey` is refused, so a key cannot be committed by accident.

```sh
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
`productFields({ downloads: true })` adds `downloads`, the files a buyer gets: see
[Digital downloads](#digital-downloads).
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
| `paymentIntent` | `text` | Stripe's payment, for you to look up. A refund uses the checkout's own record of it, never this field, which can be edited. |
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
`access` to `ordersCollection()`; the rules you give replace these. Refunding and cancelling stay an admin's, whatever
rules you give (see [Refunds](#refunds)).

There is one exception, on purpose: a signed-in [visitor](visitors.md) reads their own orders, in a short form
without the email, address, payment or note, through [`GET /api/shop/orders`](#a-visitors-orders).

[Webhooks](webhooks.md) and the webhooks of [automations](automations.md) hear of each new or changed order, with its
collection and id, and `entry: null`: never the customer's details, whatever rules the orders collection has.

### States

| State | Means |
|---|---|
| `paid` | Stripe has taken the payment. Every order starts here. |
| `fulfilled` | You have shipped it, or delivered the goods. Set by hand in the admin. |
| `refunded` | Given back in full. A part refund keeps the state and raises `refunded`. |
| `cancelled` | Stopped before it was fulfilled; the stock it took went back. Money is refunded separately. Once its stock is back, it stays `cancelled`. |

The shop makes an order only from Stripe's signed webhook, never from the page the browser returns to, so a customer
can't forge one, and a closed tab doesn't lose one (see [the Stripe webhook](#the-stripe-webhook)). An admin, or a
role you give `create` on the orders collection, can still make an order by hand, as for any collection, to record a
sale made elsewhere; marked `paid`, it is paid only by their word. Such an order has no checkout behind it: it can't
be refunded from the admin or the API (refund it in Stripe), and cancelling it puts no stock back. A refund made in
Stripe's dashboard raises `refunded` and, when it is all of it, sets `refunded`.

### Refunds

`POST /api/shop/orders/:id/refund` gives money back through Stripe. Send `{ "amount": 1500 }`, in the smallest unit,
or nothing (or `{}`) to refund all that is left: what was charged less `refunded`.

**Who.** A signed-in user whose role is `admin`, and only when the role, the site and the orders collection's own
`access.update` rule allow them to change this order. Not API keys, visitors, editors, automations or a role of your
own, even when `ordersCollection({ access })` lets that role change orders: money is an admin's. Anyone else gets
`401` or `403`, for an order that exists or not.

**When.** The order needs a state of `paid`, `fulfilled` or `cancelled` (a cancelled order is refunded after
cancelling, as cancelling gives no money back), and something left to refund. The state, `total` and `refunded` are
read from the published copy of the order, which is its record (the draft when it is not published). Send `If-Match`
with the revision you showed (the admin does), and a change made since is `412` before Stripe is asked.

**Which payment, and how much.** The payment refunded is the one the checkout that made the order took, as the
checkout keeps it, never what the order's fields say: anyone who may change orders can edit those. So an order that
no checkout made (one made by hand or imported) has no payment to refund here, and one whose `paymentIntent` names
another payment than its checkout's, or whose currency is not the checkout's, is refused (`409 { error: 'no_payment'
}`); refund those in Stripe's dashboard. The amount may not be more than is left: what the checkout charged (or the
order's `total`, when that is lower) less `refunded`. A raised `total` lets nothing more be refunded.

**Stripe.** One `POST https://api.stripe.com/v1/refunds`, form-encoded, with the `payment_intent`, the `amount` and
`metadata[order]`, the secret key as a bearer token, redirects refused and 15 seconds to answer. Its `Idempotency-Key`
is made from the order's id, the amount refunded before and the amount: a second click, or a retry after an answer
was lost, is the same refund at Stripe and not a second one; a later refund of the rest starts from more refunded, so
it is a new one. A second request for an order while one is on its way is `409 { error: 'busy' }`. The address is
fixed in the code, never read from the config or the environment.

**The record.** Once Stripe made the refund (`succeeded`), the order's `refunded` becomes what was refunded before
plus this amount, never lower than it is and never above the total, on the draft and the published copy; at the
total, `state` becomes `refunded` (a `cancelled` order stays `cancelled`). A line is added to the `note`: the time,
the amount, who, and Stripe's refund id. It is written through the same path as a save, with the admin as its author,
and tried again from the order as it is now when it changed meanwhile.

**A pending refund.** Some payment methods give money back over days, and Stripe answers such a refund `pending`.
It may still fail, so it is not counted: the answer is `202` with `recorded: false`, the note says the refund was
asked for and is counted once Stripe has made it, and the `charge.refunded` webhook raises `refunded` then. The admin
says so. Stripe counts a pending refund in the charge's `amount_refunded`, and may send `charge.refunded` for it at
once; a refund that fails after that is not taken off the order's `refunded`: Stripe's dashboard shows it, and
`refunded` is yours to correct.

**The webhook at the same moment.** Stripe also sends `charge.refunded` for the refund, with the total refunded so
far. Both only ever raise `refunded`, to an absolute amount: when the webhook comes first, the refund finds
`refunded` already there and adds nothing; when it comes after, the webhook finds nothing higher to set. A refund made
meanwhile in Stripe's dashboard is kept, since nothing lowers `refunded`. When the money went back but the order could
not be written (a hook refused it), the answer says `recorded: false`, the server's log says why, and the webhook
records it.

| Answer | |
|---|---|
| `200 { id, refund: { id, status, amount, currency }, state, refunded, revision, recorded }` | Refunded. |
| `202 { …the same, refund: { status: 'pending', … }, recorded: false }` | Stripe is making it; counted once its webhook says it is made. |
| `400 { error: 'invalid', issues }` | The body is not `{ amount? }`, or the amount is not a whole number above 0. `415` for a body that isn't JSON, `413` above 1 KB. |
| `401`, `403`, `404` | Not an admin; the order isn't there, or is another site's. |
| `409 { error: 'state' \| 'no_payment' \| 'nothing_to_refund' \| 'busy' \| 'refund_canceled' }` | Not now. |
| `412 { error: 'stale', revision }` | `If-Match` names an older revision. |
| `422 { error: 'amount_too_large', remaining }` | More than is left. |
| `502 { error: 'payment_provider_error', code? }` | Stripe refused it or could not be reached; `code` is Stripe's (such as `charge_already_refunded`). Nothing of Stripe's message, nor the key, is in the answer; the log has the rest. |
| `502 { error: 'refund_failed' \| 'refund_not_finished' }` | Stripe made the refund, but it failed, or waits for the customer (`requires_action`): not recorded; the webhook records it if it goes through. |

Each refund is in the audit log as `shop.refund`, by the admin, with the amount, the currency, Stripe's refund id and
its status; one that failed as `shop.refund_failed`.

### Cancelling an order

`POST /api/shop/orders/:id/cancel`, with no body or `{}`, for the same admins as a refund. Only an order in state
`paid` can be cancelled: not one that is fulfilled, refunded in full or cancelled already (a second cancel is `409 {
error: 'state' }`). A part refund doesn't stop it; the rest can be refunded afterwards.

**No money goes back.** Cancelling sets `state` to `cancelled` and puts the stock back, and that is all. Refund the
money separately, with a refund here or in Stripe; the answer's `refundable` says how much is left.

**The stock.** What goes back is exactly what the webhook took when the order was paid, which the checkout keeps,
written in the same transaction as the stock it took: per line, how many from the product's published copy and how
many from its draft, where the stock is counted. Never what the order or its `note` says, which can be edited. Each
goes back where it was taken: the variant's row the line was bought as (by the row's id, so a renamed variant is
found), else the product, in the published copy and the draft, each by what was taken from it. Nothing is put back:

- what wasn't taken: of a product whose stock isn't counted (or wasn't when the order was paid), what was short when
  it was oversold, or a line whose product or variant was gone when the order was paid (even when it is back since);
- to a product that has been deleted since, or a variant row that is gone, or where the stock isn't counted any more;
- to a product the admin may not change: as their own save of it would be, the role and the products collection's
  `access.update` rule decide;
- for an order with no record of the stock it took: one made by hand or imported, or one paid before 0.40, which kept
  no record. Cancelling it changes its state only.

Each of these is listed in the answer's `notes` and added to the order's note. The order and the products are written
together, through the same path as a save, with the admin as author; when a hook refuses, nothing is changed and its
answer is passed on.

**Once only.** In the same transaction the checkout records that its stock is back. A second cancel then answers `409
{ error: 'already_restocked' }` and puts nothing back, and the order stays `cancelled`: a save, publish, restored
version or release that would make either copy of it anything else is refused with `409 { error: 'restocked' }`, as
the stock it took is on sale again. (An order whose cancel put nothing back is not held to this.)

| Answer | |
|---|---|
| `200 { id, state: 'cancelled', revision, restocked: [{ product, title, variant?, quantity }], notes, refunded: false, refundable: { amount, currency } }` | Cancelled. |
| `409 { error: 'already_restocked' }` | Its stock was put back by an earlier cancel. |
| `400`, `401`, `403`, `404`, `409`, `412`, `413`, `415` | As for a refund; `409 { error: 'state' }` for a state other than `paid`. |

It is in the audit log as `shop.cancel`, by the admin, with how many lines and items went back.

### In the admin

The page of an order has an **Order** panel: the state, what was paid, and what has been refunded of it. An admin
refunds from there (the amount starts as all that is left; a dialog asks first, with the amount) or cancels (a
dialog says that the stock goes back and that no money does). Both wait for the page's own saves, and refuse while
the form has changes that are not saved: save or discard them first. Afterwards the order is loaded again. Of a
refusal by Stripe only Stripe's `code` is shown (such as `charge_already_refunded`); its message stays in the server's
log. A pending refund is said to be on its way, and a cancel that put no stock back says to read the note. A refund
of an order with no checkout behind it is answered that the order has no Stripe payment to refund. Users who may not
refund or cancel see the panel without the buttons working.

### A visitor's orders

`GET /api/shop/orders` gives a signed-in visitor (`Authorization: Bearer <visitor token>`) their own orders: those
whose `visitor` is the id of their account, in the draft and the published copy alike, published, of the request's
site. Nothing in the request picks the visitor, and an email never matches: a guest's order stays out of an account
that later signs up with the same address. Newest first, `?limit=` 1 to 50 (default 20), and `?after=<next>` for the
next page.

```json
{
  "docs": [
    {
      "id": "…",
      "createdAt": "2026-12-18T10:00:00.000Z",
      "state": "paid",
      "total": { "amount": 3998, "currency": "EUR" },
      "tax": null,
      "shippingCost": null,
      "refunded": { "amount": 0, "currency": "EUR" },
      "lines": [{ "title": "Mug", "sku": "MUG-1", "variant": null, "quantity": 2, "unit": { "amount": 1999, "currency": "EUR" }, "total": { "amount": 3998, "currency": "EUR" } }]
    }
  ],
  "next": null
}
```

Never the email, name, address, payment, checkout, visitor or note. This passes the orders collection's read rule,
which is for admins, on purpose; a field rule (`access.read`) you put on one of these fields still applies, and a
field it keeps from the visitor is left out. Without a token it is `401`; users and API keys get `403`, as they read
orders through `/api/<orders>` by its rules. When the products have files to download, each order also has
`downloads`, the links to its files, see [Digital downloads](#digital-downloads); it is empty for an order that
gives none.

## Digital downloads

A product can come with files: an e-book, a preset pack, a licence. The buyer gets links to them once the order is
paid, and nobody else does.

```ts
fields: [
	{ name: 'title', type: 'text', required: true },
	...productFields({ currency: 'EUR', downloads: true }),
],
```

`downloads: true` adds a `downloads` field to the product: several [private files](media.md#private-files), picked
or dropped in the admin like any attachment. That is all the setup there is. The limits can be changed in `shop`:

| `shop.downloads` | | Default |
|---|---|---|
| `days` | How long the links in the confirmation email work. 1 to 365. | 7 |
| `times` | How often one order may download each file. 1 to 1000. | 10 |

**Where the buyer gets the links.**

- [`GET /api/shop/orders`](#a-visitors-orders) lists `downloads` with each order of a signed-in visitor:
  `{ filename, mimeType, size, url, expiresAt, remaining }`. The `url` is a path on the CMS's own address and works
  for one to two hours; ask for the list again for fresh ones. Show them on the customer's account page.
- The [confirmation email](#emails) lists the files with full links that work for `days` days, when the server
  knows its own address (`url` in the config). This is how a guest, who has no account, gets their files: without
  `email` and `url` in the config a guest has no way to them.

```js
const { docs } = await cms.request('/api/shop/orders'); // with the visitor's token
for (const file of docs[0].downloads) {
	// <a href={CMS_URL + file.url} download>{file.filename}</a>, file.remaining downloads left
}
```

**What a link opens.** A link is signed for one file and one order, and the order is asked every time it is
opened:

- The order must be `paid` or `fulfilled`. A full refund or a cancel takes the files back at once, also from links
  that were already sent: they answer `404`. A partial refund leaves them.
- The file must be in the product's `downloads` now. The files are the product's current ones, not copies made at
  the sale: publish a corrected edition and past buyers get it; take a file out and past buyers lose it. A product
  that is no longer published still gives its files to those who bought it, and a file that a product gives can't
  be deleted from the library.
- Each download is counted for the order and the file. After `times` downloads the answer is `410` with
  `{ "error": "used_up" }`. A `HEAD` request is not counted.

**Who else can read the field.** Nobody but your users. `downloads` has a read rule (`({ user }) => user !== null`),
so the public product API, visitors and API keys never see it, with or without `depth`. `defineConfig` refuses a
`downloads` field that isn't private, isn't a list (`many`), is localized or has no read rule of its own, since
without one every signed-in reader of a product would be given its files.

**Good to know.**

- A link works for whoever has it, so a buyer can pass it on; `times` is what limits that.
- Some mail servers open every link in a mail to scan it, which uses up a download. Keep `times` above 1.
- The download count is kept for the order, not for the buyer, and there is no page for it in the admin yet. To
  give a buyer more downloads, raise `times`.
- Files are sent whole, from the CMS: fine for documents, archives and music, not for many gigabytes.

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
product has variants) and `quantity` (a whole number from 1 to 99; of a product whose stock is counted, at most
`shop.maxPerCustomer` for a stranger, see below), and an optional `email`. Anything else is
refused, a price, a total, a currency or a title among them: those come from the database alone. A product and
variant appears once; send one line with the quantity. A product that has variants is bought as one of them.

**What is sold.** The published copy of a product, as `GET /api/<products>/:id` gives it to the caller: never a
draft, a change saved but not published, an unpublished or a deleted product, nor one of another site. The
products collection's `access.read` applies to the caller (anonymous, a visitor, an API key or a user), and so do
the field rules: a product whose price, title or variants the caller may not read can't be bought, and is answered
as not found. Most shops give the products `access.read: 'public'`. A variant without a price costs the product's.
A price must be above 0 and in `shop.currency`.

**Stock.** In one SQLite transaction, the stock of each counted line (`stock` not empty) is compared with what open
checkouts hold (and those whose payment is on its way, see [the stock](#what-each-event-does)), and held for this one
for 35 minutes. The stock itself is not lowered: the webhook does that when Stripe says the order is paid. The Stripe
session ends after 31 minutes (Stripe's least is 30), so it can't be paid for once its stock is free again. A product
or variant whose `stock` is empty is not counted and holds nothing. An expired checkout frees its stock; so does one
Stripe refused to open.

**Stock you hide.** The answer to a checkout never holds the stock, but it does say whether there is enough: `409
out_of_stock` or not. So a caller who may not read the `stock` field (a field rule `access.read`) still learns, by
trying, whether at least *n* are left, for an *n* up to what one customer may hold (`maxPerCustomer`, 10 by default;
above it the answer is `per_customer_limit` whatever the stock), and at most 10 tries in 10 minutes per address. A
site's server with an API key or a user is not held to `maxPerCustomer`, and learns it up to 99.

**The page Stripe sends back to.** `successUrl` gets `?session_id={CHECKOUT_SESSION_ID}` (or `&session_id=…`), which
Stripe fills in with its session id, the `checkout` of the order to come. To place it yourself, put
`{CHECKOUT_SESSION_ID}` in `successUrl`, such as `https://example.com/thanks/{CHECKOUT_SESSION_ID}`, and it is left
as it is. That page only thanks the customer: the order is made from the webhook, never from it.

### Languages

With `localization` in the config, the body of a checkout may have a `locale`, one of `localization.locales` (any
other value is a `400`). `{locale}` in `successUrl` and `cancelUrl` becomes it, so a customer who paid on the Spanish
site comes back to `https://example.com/es/thanks`. Without a `locale`, it is the default locale. The product
titles sent to Stripe, and kept on the order, are read in that language, falling back to the default locale where
one has no title. Stripe's page is shown in it too when Stripe has the language (`es`, `fr`, `de`, `pt-BR` and so on;
a locale Stripe doesn't have is not sent, and Stripe picks the language from the browser). `{locale}` in either
address without `localization` stops the server from starting. The emails of an order are in one language only.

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
| `409` | `{ error: 'per_customer_limit', item, product, variant?, max }` | With that line, this address or visitor would hold more than `max` (`shop.maxPerCustomer`) of the product or variant in its open checkouts. |
| `413` | `{ error: 'too_large' }` | The body is over 16 KB. |
| `415` | `{ error: 'unsupported_media_type' }` | Not sent as `application/json`. |
| `422` | `{ error: 'not_for_sale', item }` | That line has no price above 0 in the shop's currency, or two variants of the name. |
| `422` | `{ error: 'total_too_large' }` | More than Stripe takes in one payment (99,999,999 in the smallest unit). |
| `429` | `{ error: 'too_many' }` | 10 tries in 10 minutes from one address. `Retry-After` says when to try again. |
| `429` | `{ error: 'too_many_pending' }` | 5 open checkouts from this address or visitor, 20 from its IPv6 /48, or too many open in all (400 for a guest, 500 for a signed-in visitor, an API key or a user). `Retry-After` says when the first ends. |
| `502` | `{ error: 'payment_provider_error' }` | Stripe could not be reached or refused; the server's log says why. Nothing is held. |

**Limits on strangers.** A checkout holds stock, so how many a stranger can open is capped: 10 tries per address in
10 minutes, 5 open checkouts per address and per signed-in visitor, 20 per IPv6 /48 (a network is usually given a
whole /48, 65,536 /64s), and 500 open in all, of which guests may fill 400: the last 100 are for signed-in visitors,
API keys and users, so strangers together can't keep a shop's customers out entirely. Of one product or variant
whose stock is counted, one address or visitor holds at most `shop.maxPerCustomer` (default 10) in its open
checkouts together, so a few addresses can't hold all of a product for long; set it lower for limited editions, higher
for a shop whose customers buy by the box. It is a fixed number, not a share of the stock, so the answer tells nothing
of the stock. An IPv6 address counts by its /64, which one customer's network usually has whole, and an IPv4 address
written inside IPv6 (`::ffff:203.0.113.5`) as itself. A line may still ask for up to 99: of a product whose stock
isn't counted that holds nothing, and of a counted one this cap applies first.

An API key or a user's session is not counted per address, as a site's own server may call for many customers: such a
site calls with an API key that may read the products. Keep that key on your server; one in a page's code lets anyone
skip these limits. Send the request from a browser only with your site in `cors.origins`; the body must be JSON, so
another site's page can't send it without that.

**Behind a proxy**, the address is the connection's unless `trustProxy` is set, and `X-Forwarded-For` is ignored. A
shop behind a proxy or a CDN without `trustProxy` sees every customer as the proxy, so they all share one address's
limits: 10 checkouts in 10 minutes and 5 open for the whole shop. Set `trustProxy` (see
[deployment](deployment.md)) to the number of proxies in front of the server.

Each checkout that opens is in the audit log as `shop.checkout`, with Stripe's session id and the total, and, for a
guest or a visitor, without the address or the browser, which the log would keep for `audit.days` (a year by
default). The address of a guest (or its /64) is kept with the checkout only while it is open.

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

```sh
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
| `checkout.session.completed` | When `payment_status` is `paid` (or `no_payment_required`): makes the order. When it is `unpaid`, a payment method that takes days (such as a bank debit): the checkout becomes `processing` and keeps its stock held for 14 days (see below). In the audit log as `shop.checkout_processing`. |
| `checkout.session.async_payment_succeeded` | Makes the order of such a payment, once it is paid. |
| `checkout.session.async_payment_failed` | The checkout is `failed`, its stock free again. No order. |
| `checkout.session.expired` | The checkout is `expired`, its stock free at once rather than after 35 minutes. No order. |
| `charge.refunded` | The order's `refunded` becomes the charge's `amount_refunded`: only ever up, never above the order's `total`. When that is all of it, `state` becomes `refunded` (a `cancelled` order stays `cancelled`). A payment the shop doesn't know is ignored. When the charge names a checkout (`metadata.checkout`) whose order isn't made yet, as while the paid event still fails, the answer is `500`, so that Stripe sends it again once the order is there; for a checkout older than three days, Stripe's time of trying, it is ignored. |

**Payments that take days.** A bank debit (SEPA, ACH and the like) is submitted on Stripe's page but paid days
later. Its `checkout.session.completed` comes with `payment_status: 'unpaid'`: the checkout becomes `processing`, its
reservation is held for 14 days from then instead of 35 minutes, and it is counted with the open checkouts when stock
is compared, but not toward the open checkouts per address, visitor or network nor those in all. `async_payment_succeeded` makes the
order from it (no oversold), `async_payment_failed` frees the stock at once, and after the 14 days the checkout is
`expired` and its stock free; a payment that still comes after that makes its order, noted as oversold when the stock
is gone.

**A session the server didn't save.** When the server stopped between Stripe opening the session and saving its id,
the checkout is found by its own id, which the session carries (`client_reference_id`, `metadata.checkout`), and gets
the session then; only a checkout that has no session yet is found this way.

**The order.** In one SQLite transaction the order is written and published, the stock taken and the checkout
marked completed, with the payment, what was charged, the stock taken from each copy of each product and the order's
id, which refunds and cancelling go by; then its reservation is gone. Stripe sends an event more than
once, and sometimes twice at the same time: the second finds the checkout completed and makes nothing, and the
order's unique `checkout` is a second guard. The order holds `state: 'paid'`, the session as `checkout`,
`paymentIntent`, the customer's `email` (Stripe's, else the one given at checkout) and `name`, `visitor` when a
visitor checked out, `shippingAddress` (what Stripe collected for shipping), the `lines` as the checkout priced
them, `total` (what Stripe charged, tax and shipping in), `tax` and `shippingCost` when Stripe added them, and
`refunded` 0. It is written as an editor's save is: with its versions, `beforeChange` and `afterChange` hooks, the
`entry.publish` webhook (with `entry: null`, see [who can see orders](#who-can-see-orders)), automations
(`entry.created`, `entry.published`) and realtime events (for readers the orders' rules let in). It is in the audit
log as `shop.order`, by "Stripe", with the checkout, the session and the total. The order is made from the checkout
the customer was priced at, never from the request of the page Stripe sends them back to.

**The stock.** Each line whose stock is counted takes its quantity off the product, or off the variant's row it was
bought as, in the published copy and in the draft alike: a change saved but not published keeps its own stock,
less what was sold, and stays unpublished. The product's revision goes up, its live copy is purged from the CDN, its
realtime event is sent and the `entry.publish` webhook fires for it, as the live copy changed. It is not a publish,
though: the product's `publishedAt` stays (so does its place in a list sorted by it), no version is kept at all (a
sale would push your publishes and saves out of the history; a stock count is not an edit, so cancelling an order puts stock back the same way),
and automations hear `entry.updated` for the draft, never `entry.published`. Stock never goes below 0. A payment that
comes after its reservation ended (a late webhook, a payment that took longer than its 14 days) still makes the
order, since the money was taken; when the stock is short by then, it is set to 0, the order's `note` says
`Oversold: <title> short by <n>`, the owner's notice says so, and so does the server's log. Refund it or find more.

The live copy is checked as a save is (the collection's fields and their checks) before it is written. The product's
`beforeChange` hooks see the draft only: a value a hook works out from the stock (a `soldOut` flag, say) is right in
the draft at once, and reaches the published copy at its next publish. When the variant a line was bought as is gone
from the product by the time of the payment (deleted, or its name now on two rows), nothing is taken for that line and
the order's note says `Stock not taken: <title> (<variant>): the variant is gone`.

**When the amount differs.** The order is made all the same, as the money was taken, but when Stripe's subtotal or
currency is not the checkout's (which only a change in Stripe's dashboard or a fault can cause), its `note` says
`Amount mismatch: ...`, the owner's notice and the server's log say it too, and `total` is what Stripe charged. A
discount Stripe applied is noted as well.

**When a write is refused.** When a `beforeChange` hook of the products refuses the stock, or its live copy no
longer passes the collection's checks, the order is made without it and its note says `Stock not taken`. When the
product was saved by someone else while the stock was being taken, three times running, nothing is made and the answer
is `500`, so Stripe tries again: the stock is never left untaken for that. When the order doesn't pass the orders collection's own checks (a required
field of your own), it is saved as it is and its note names the fields. When an `afterChange` hook of the orders
fails and undoes the order, the checkout is put back as it was and the answer is `500`, so Stripe tries again.

### Emails

With `email` in the config, every new order sends:

- **A confirmation to the customer**, unless `shop.confirmation` is `false`: the lines with their amounts, shipping,
  tax and the total, and the links to the order's [downloads](#digital-downloads) when it has any and `url` is in
  the config. Nothing the customer typed (a name, an address) goes into it.
- **A notice to `shop.notify`**: the order's id, the customer's email (as `Reply-To`) and name, where to ship, the
  lines, the total, and anything the order needs a look for.

Both are plain text. An address with a line break or other characters that don't belong in one is not used, and
the name and address are put on one line, without control characters. A mail server that fails never fails the
webhook: the order is kept, the mail is tried twice more, and a failure is in the log and the audit log
(`email.failed`).

## Privacy

A customer who signs in as a [visitor](visitors.md) can ask for their data and for their account to be deleted
(`GET /api/visitors/me/export`, `DELETE /api/visitors/me`; admins do the same for a request that comes by email). With
`shop` set:

- **The export** has two more lists, `orders` and `checkouts`, for the orders whose `visitor` is the id of that
  account in the order's record, its published copy (the draft for an order never published), which is the copy
  exported. Never matched by email, and never another visitor's: a draft an admin saves with another visitor's id
  gives that visitor nothing until it is published.
  - Each order has what the list above has (`id`, `createdAt`, `state`, `total`, `tax`, `shippingCost`, `refunded`,
    `lines`) and, as they are the visitor's own data, `email`, `name` and `shippingAddress`. Never the `note`, which is
    the owner's, and never the Stripe checkout session or payment ids.
  - Each checkout of theirs has `status`, `email`, `lines`, `total`, `createdAt` and `completedAt`, and the `ip` while
    the checkout is open (it is blanked when the checkout ends).
  - A field rule (`access.read`) you put on an order field applies here as to the visitor's list: a field it keeps from
    the reader is left out of the orders and of the checkouts, which hold the same email, lines and total.
- **Deleting the account keeps their orders**, as you must keep your accounting records, but cuts the link: each
  order's `visitor` is emptied (a normal save, so it has a version and fires your hooks and webhooks, as the author
  `Shop`) and so is `visitor_id` in their checkouts. A checkout still open when the account goes makes its order without
  the link. If an order can't be saved (a `beforeChange` hook refuses it), the account is deleted all the same and the
  log says which order still names it; the id belongs to no account any more. One more case keeps the id: a payment
  whose order Stripe's webhook is writing at the very moment the account is deleted read the checkout before its link
  was cut, so its order can be saved with it. That id, too, belongs to no account, so nobody can sign in to read the
  order through it; empty its `visitor` by hand if you find one.
- **The order keeps the customer's email, name and shipping address**, and so do its earlier versions. They are yours
  to keep for as long as the law asks of you for tax and accounting records, and **yours to erase when that time is up**:
  delete the order, or empty `email`, `name` and `shippingAddress` in the admin. brace-cms doesn't do it for you.
- **Completed checkouts** lose their `email`, `ip` and visitor link 90 days after they were paid (checked hourly). The
  row's session, payment, order, totals and record of the stock taken stay, so refunds, cancels and Stripe's
  repeated events keep working.
  Checkouts that expired or failed are deleted after 30 days.

## What is left to Stripe

- **Cards.** Stripe's page takes the card, 3-D Secure, Apple Pay and Google Pay. brace-cms never sees a card number.
- **Tax.** `tax: true` asks Stripe Tax to work it out. There are no tax tables here.
- **Shipping.** `shipping.countries` asks Stripe to collect an address in those countries. Rates are set in Stripe.
- **Receipts and invoices.** Stripe can send receipts. Invoice numbering is yours to do.

## What is not included

- **Carts.** There is no cart on the server: your site keeps it (in the browser, say) and sends it to the checkout
  once. A checkout is one payment.
- **Discount codes and coupons.** None here. A discount set up in Stripe is taken off by Stripe and noted on the order.
- **Subscriptions.** Not covered: a checkout is one payment (Stripe Checkout in `payment` mode). Recurring billing,
  trials and plans are Stripe Billing's, outside the shop; use Stripe's own customer portal and webhooks for them.
- **Several currencies.** One `shop.currency`; no conversion, no prices per country.
- **Invoice numbering**, credit notes and accounting exports: yours, or your accountant's software's.
- **Other payment providers.** Stripe only. PayPal, Klarna and the like work where Stripe Checkout offers them.
- **Marketplaces**, several sellers or payouts to others.
- **Shipping rates and labels**, beyond the countries Stripe collects an address for.
- **Your legal duties**: withdrawal and return rights, terms of sale, the information a shop must give, keeping and
  later erasing order records (see [Privacy](#privacy)). The shop gives you the records; what the law asks of a seller
  stays with the site.
