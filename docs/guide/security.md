# Security

What two reviews of brace-cms checked: [sign-in](#sign-in), and [the shop](#the-shop), which takes money; and the
rules [private files](#private-files) keep. For
the rules every way of reading and writing entries follows, see [access](access.md).

## Sign-in

What the login code of brace-cms does, and what was checked in a review of all of it: the password login, two-factor
login, invites and API keys, and the sign-in links, providers, passkeys and visitor accounts. It was done by reading
the code and writing tests for what could go wrong; it was not an outside audit, and none of the providers, authenticators
or mail servers were tried for real. Report a problem you find with a way to repeat it.

### What is checked

**Secrets**
- Sessions, invites, reset and sign-in links, email confirmations, one-time codes, OAuth state and bindings are random
  (at least 128 bits, from `node:crypto`). The database holds only their SHA-256 hash, so a copy of it signs nobody in.
- A link or code is checked and used up by one statement, so it works once, even with two requests at the same time.
  Expiry is checked in that statement, against the server's clock.
- Every sign-in makes a new session token, so one can't be fixed in advance.
- A password change or reset ends the user's sessions (a visitor changing it keeps only the current one). Disabling or
  deleting a visitor, or deleting a user, ends theirs.
- A password is stored as scrypt. An account made by a provider has no password, and the empty one never matches.

**Not telling who has an account**
- Asking for a reset or sign-in link, signing up as a visitor, and asking for passkey options answer the same for any
  address, and send the email in the background. A login against an address with no account takes as long as one with.
  The one thing said only to someone who has the password is that a visitor's email isn't confirmed yet.
- Asking for links and signing up are limited per email and per address (5 and 20 an hour). Wrong passwords and codes
  lock an email for 15 minutes after 5; for visitors only failures count, and a right password clears them.

**Providers (OAuth and OIDC)**
- `oauth4webapi` checks PKCE, `state`, `nonce` and the ID token's signature, issuer, audience and expiry.
- Where the provider sends people back is made from `url`, never from the request's `Host`.
- A flow lasts 10 minutes and is used once. It is tied to the browser that began it (a cookie in the admin; a `binding`
  that a visitor's site keeps), so a link someone else started can't sign you in as them.
- A person is matched to an account by the provider's own id, or by an email **the provider says is verified**.
  Microsoft's email isn't proof and is used only with `trustEmail`. A new user needs `defaultRole`.
- Visitors come back to the site's page only if it is on the origin of a `visitors.links` address, with a one-time code
  that needs the binding. A session is never put in a URL.

**Passkeys**
- The relying party and the allowed origins come from the config only. A challenge works once, for 5 minutes, for the
  purpose it was made for. A counter that doesn't go up is refused. A passkey needs the person's PIN or finger, so it
  counts for two factors. A visitor's passkeys are kept apart from the admin's (their own table and `rpId`), and they
  are deleted when the visitor resets the password, is deleted, or loses an unverified account to the real owner.

**Links in email**
- They are built from `url` (admin) or `visitors.links` (your site), and open a page that asks for a button press before
  the token is used, so mail scanners don't use them up.

**Cookies and cross-site requests**
- The admin's cookies are `httpOnly` and `SameSite=Lax`, and `Secure` on https. The API reads a bearer token, not a cookie,
  so other sites can't ride on a login. Visitor tokens are kept by your own pages and server; a page on another origin can call the API only if it is in `cors.origins`.

**Headers**
- Every answer of the API and the admin has `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`. The
  admin's pages also have `X-Frame-Options: SAMEORIGIN`, so another site can't frame them; live preview, which frames
  your site from the admin, is not affected.

**Logs**
- The audit log keeps who and what, never a password, token or code. Failed logins are logged, and so is every
  backup download (`backup.download`), as a backup holds every secret in the database.

### Found and fixed in the review

- A visitor's login counted every attempt toward the limit, so five good sign-ins in a quarter of an hour locked them out.
  Now only failures count.
- Someone could sign up with another person's address and a password they chose. If the owner then proved the address through a
  provider or a sign-in link, the account came with the attacker's password. Now that password is removed, and the
  sessions with it. (If the owner confirms the address with the link of the sign-up email itself, the account is theirs
  but the password is still the one chosen at sign-up; sites that care can send people to choose a password on that page.)

### Not covered

SAML. Alerts for an unusual sign-in. Limits kept across restarts or
several servers: the counters are in memory, so each process has its own.

## The shop

The [shop](shop.md) takes money through Stripe, so it is built for strangers who try to pay less, take stock they
won't pay for, read others' orders, or make the server spend; and for staff whose rights are narrower than an
admin's. It was reviewed by reading the code and by tests that drive the real server with a fake Stripe; Stripe itself
was not called. These are the rules it keeps.

**Prices come from the database.** A checkout names products, variants and quantities, nothing else: a price, total,
currency or title in it is refused. Each line is priced from the published copy of the product the caller may read,
in one SQLite transaction with the stock check, and that is what Stripe is asked to charge.

**Orders come from Stripe's signed webhook only.** Nothing is read before the signature: an HMAC-SHA256 of the raw
bytes with the endpoint's secret, compared in constant time, within 5 minutes of the server's clock. A test key takes
test events only, a live key live events only. The page the customer returns to makes nothing. A paid event makes the
order, takes the stock and claims the checkout in one transaction, so an event sent twice, or twice at once, makes one
order. Staff can still make an order by hand, as for any collection: it has no checkout behind it, so it can't be
refunded through the shop and cancelling it puts no stock back.

**Stock is reserved, then taken once.** A checkout holds its stock for 35 minutes, longer than the 31-minute Stripe
session, so a payment can't come for stock that was freed. A payment that takes days (`processing`) holds it for 14.
The webhook takes the stock in the transaction that makes the order and records, with the checkout, what it took from
each copy of each product. Cancelling puts back exactly that, never what the order or its note says, into products the
admin may change, and records that it did: a second cancel puts nothing back, and the order can't be set back to paid.

**Refunds go to the checkout's own payment.** The payment refunded is the one the checkout kept, never the order's
`paymentIntent`, which staff can edit; the amount is capped by what the checkout charged, whatever `total` says. A
refund has an Idempotency-Key from the order, the amount and what was refunded before, so a double click is one refund
at Stripe. One that Stripe answers `pending` is counted only once Stripe says it is made. Only an admin refunds or
cancels, whatever rules the orders collection is given.

**Calls to Stripe** go to addresses fixed in the code, with redirects refused and a timeout. The secret key is read from
the environment, is never in the config, an answer or a log line (Stripe's messages are logged without it, and only
Stripe's `code` reaches the admin).

**Caps on strangers.** 10 checkout tries per address in 10 minutes; 5 open checkouts per address (an IPv6 /64) and per
visitor, 20 per IPv6 /48, 500 in all of which guests fill at most 400; at most `shop.maxPerCustomer` (10) of one
product per address or visitor in its open checkouts; 20 lines of at most 99; bodies of 16 KB (checkout), 512 KB
(webhook) and 1 KB (refund, cancel). The answer to a checkout never holds the stock.

**Privacy.** Orders are read by admins alone by default, and `access.read: 'public'` on them is refused. Webhooks and
automations' webhooks get an order's id, never its fields. A visitor reads their own orders, matched by their account's
id, never by an email, in a short form without the address or the payment. Their data export reads the order's
published copy, which must name them. Deleting their account cuts the link from their orders and checkouts. A
completed checkout loses its email, address and visitor link after 90 days; a guest's IP address is kept only while
its checkout is open, and is never in the audit log.

**What you must do**

- Add the webhook endpoint in Stripe with the five events the [shop guide](shop.md#the-stripe-webhook) lists, and put
  its signing secret in `STRIPE_WEBHOOK_SECRET`. Give test and live mode their own endpoint and secret, and use a test
  key (`sk_test_`) until you go live.
- Keep the secret key on the server, in the environment. Never put a key that writes (an API key with write access, or
  Stripe's) in a page's code; a site's server that checks out for customers uses a read API key, kept on that server.
- Set `trustProxy` behind a proxy or a CDN, or every customer shares one address's limits.
- Keep orders from roles that don't need them: when you pass `access` to `ordersCollection()`, its rules replace the
  admin-only ones, and every role that may read orders reads customers' addresses. Don't give a role `create` or
  `update` on orders lightly: it can mark an order paid or change its details (though never what a refund pays back).
- Keep order records as long as the law asks, and erase the customer's details after that: brace-cms doesn't.
- Refund in Stripe's dashboard what the admin can't (an order made by hand), and check Stripe for a pending refund
  that failed.

**Not covered.** Fraud checks beyond Stripe's own (Radar). Several servers: the caps per address are counted in each
process, though open checkouts and stock are counted in the database. A refund that fails after Stripe said it was
pending is not taken off the order.

## Private files

A [private file](media.md#private-files) is one that only some people may have. These are the rules it keeps;
they are tested in `media-private.test.ts` and `field-access.test.ts`.

**A link opens one file, for a while.** The link is `/uploads/<id>/<filename>?expires=…&sig=…`, where `sig` is an
HMAC-SHA256 of the file's id and the expiry (and the order, for a shop download) with a secret that is made for
the database and never leaves it. It is compared in constant time. A link for one file opens no other, and a
changed expiry opens nothing. A missing, wrong or expired signature answers `404`, the same as a file that isn't
there. Resized copies are behind the same check.

**Nobody is told of a private file who may not have it.** The library lists private files only for those who may
change media. `depth` fills one in only for a signed-in caller who passes the entry's and the field's read rules;
anonymous requests and preview links get `null`, so no response that a cache may keep holds a link. A private
image is never sent to an AI provider, and can't be put into rich text, whose addresses don't expire.

**No cache keeps one.** A private file is sent with `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`.
Every answer has `Referrer-Policy: same-origin`, so the link in the address isn't told to another site.

**A shop download asks the order each time.** A link to a file of a [paid order](shop.md#digital-downloads) is
signed for that file and that order. Opening it checks that the order is still paid or fulfilled and that its
product still gives the file, and counts the download against `shop.downloads.times`; a refunded or cancelled
order answers `404`, a used-up one `410`. The product's `downloads` field is read by users only, so no product
response gives a visitor, a key or a stranger a link. Tested in `shop-downloads.test.ts`.

**What it doesn't do.** A link works for anyone who has it until it expires, so it can be passed on. Links are in
the access logs of your proxy. A file that was public before keeps the copies made then. And the `uploads` folder
must not be served by another web server, which would know nothing of all this.
