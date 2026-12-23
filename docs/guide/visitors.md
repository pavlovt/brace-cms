# Visitor accounts

Accounts for the people who visit your site: members areas, gated content, a profile. They are kept apart from the
users of the admin: their own table, their own sessions, no role, and no way to write entries or reach the admin.

```ts
defineConfig({
	email: { from: 'site@example.com', smtp: { host: 'smtp.example.com', port: 587 } },
	visitors: {
		// signup: false,   // closes sign-up: no new accounts
		fields: [{ name: 'name', type: 'text', required: true }], // the profile, checked like a form
		links: {
			verify: 'https://example.com/verify?token={token}', // pages of your site that the emails open
			reset: 'https://example.com/reset?token={token}',
			magic: 'https://example.com/signed-in?token={token}', // optional: sign in with a link
		},
	},
	collections: [
		{
			slug: 'lessons',
			// only signed-in visitors with a verified email, and users of the admin
			access: { read: ({ user, visitor }) => !!user || !!visitor?.verified },
			fields: [ … ],
		},
	],
})
```

`visitors` is a reserved name, so no collection can be called that. Entries are still read through the collection's
`access.read` rule: a visitor reads what the rule lets them, and a collection without a rule or with
`read: 'public'` is as open to them as to everyone. A rule receives `visitor`: `{ id, email, verified, profile }`, or
null for anyone else. A rule applies to everyone, users of the admin included, so allow them too if they should read.

## The API

Your site's server (or browser code) calls these; the token that comes back starts with `bv_` and goes in
`Authorization: Bearer …` on later requests, to this API.

| Request | |
|---|---|
| `POST /api/visitors/signup` `{ email, password, profile }` | Always answers `202`, for a new address and for one that has an account (which is emailed instead), so it tells nobody who has one. A new account is sent a link to confirm the email. |
| `POST /api/visitors/verify/confirm` `{ token, password }` | Confirms the email. Login is refused until then. `password` is the one chosen at sign-up; a wrong one answers `401` and leaves the link usable. |
| `POST /api/visitors/login` `{ email, password }` | `{ token, visitor }`. Limited to 5 wrong tries per 15 minutes for an email. |
| `POST /api/visitors/logout` | Ends the session. |
| `GET` / `PATCH /api/visitors/me` | The visitor, and `{ profile }` to change it, checked against `fields`. |
| `POST /api/visitors/password` `{ current, password }` | Changes the password and ends every other session. |
| `POST /api/visitors/password-reset` `{ email }`, then `/password-reset/confirm` `{ token, password }` | A reset link by email; the same answer for any address. A reset ends every session. |
| `POST /api/visitors/magic-link` `{ email }`, then `/magic-link/confirm` `{ token }` | Sign in by a link, if `links.magic` is set. |

Links are made from `links` in the config, with `{token}` replaced, and work once: 24 hours to confirm an email, 30
minutes to reset a password, 15 to sign in. Only a hash of a token is stored. Have your page ask the visitor to press a
button that sends the token to the API, so a mail scanner that opens links doesn't use it up.

The page that confirms an email asks for the password too. Anyone can sign up with someone else's address, and without
this the owner of the address would confirm the stranger's account, password and all. Someone who gets the email without
having signed up can ignore it, or take the account with a password reset.

Passwords are stored as scrypt hashes, as the admin's are.

## Two-factor login

A visitor can turn on a second step, a code from an authenticator app or one of ten backup codes, as the admin's users
can. Your page calls, with the visitor's `bv_` token:

- `GET /api/visitors/two-factor` for the state, and `POST /api/visitors/two-factor/setup` for the secret, its
  `otpauth://` address and a QR code (shown in the authenticator app under the host of `links.verify`);
- `POST /api/visitors/two-factor/enable` with `{ "code", "password" }` from the app, which returns the backup codes once and ends the visitor's other sessions (a visitor without a password needs a session under 10 minutes old);
- `POST /api/visitors/two-factor/backup-codes` and `POST /api/visitors/two-factor/disable`, which also take a code (`disable` takes the password too, and ends the other sessions).

Once it is on, `POST /api/visitors/login`, a sign-in link (`/magic-link/confirm`) and a provider (`/oauth/exchange`)
answer `{ "twoFactor": true, "ticket": "…" }` instead of a session. Send the ticket with a code to
`POST /api/visitors/login/code` for the session. A ticket works once, for 5 minutes. Five wrong codes lock the email
for 15 minutes, and the right password doesn't buy more guesses. A password reset doesn't turn two-factor off; a visitor
who lost both the app and the backup codes is helped by an admin, from the Visitors page or with
`DELETE /api/visitors/:id/two-factor`.

## Passkeys

`visitors.passkeys` turns on passkeys (fingerprint, face or device PIN) for visitors. They belong to your site, not to
the admin, so the block is its own and needs `@simplewebauthn/server` installed:

```ts
visitors: {
  passkeys: { rpId: 'example.com', rpName: 'Example', origins: ['https://www.example.com'] },
}
```

`rpId` is the domain of the site and every origin must be on it. Passkeys made for one domain don't work on another,
and moving them isn't possible, so choose it once. The browser's part runs on your own page (it has to be on one of
the `origins`) and calls the API with the visitor's token, the way the admin does for its users:

- `POST /api/visitors/passkeys/options`, then `POST /api/visitors/passkeys` with `{ response, name }` to add one while
  signed in (send the visitor's `password` too, or, for someone with none, the session must be under 10 minutes old);
  `GET /api/visitors/passkeys` lists them and `DELETE /api/visitors/passkeys/:id` with `{ password }` (same rule) removes one and ends the visitor's other sessions.
- `POST /api/visitors/passkey/options`, then `POST /api/visitors/passkey/login` with `{ response }` to sign in, with no
  email to type. A passkey is both factors, so it skips the code of [two-factor login](#two-factor-login).
- `POST /api/visitors/passkey/second/options` and `/passkey/second` with `{ ticket, response }` answer the code step
  with one of that visitor's passkeys instead of a code.

Sign-in options and attempts are limited per address, a challenge works once, and a passkey whose counter doesn't go
up is refused. Passkeys are deleted with the visitor, and when they reset their password, so a passkey added from a
stolen session doesn't survive. They are in the visitor's data export, and a passkey sign-in is in the audit log.

## Signing in through a provider

Visitors can sign in with the providers you set up in [`auth.providers`](access.md#sign-in-with-google-microsoft-github-apple-or-your-own-provider),
if you name them in `visitors.providers`: `providers: ['google']`. The redirect address to register at the provider
is `<url>/api/visitors/oauth/<name>/callback`.

1. Your server calls `POST /api/visitors/oauth/<name>/start` with `{ "return": "https://example.com/signed-in" }`, a page of
   your site (only the sites in `visitors.links` are allowed). It gets `{ url, binding }`. It keeps `binding` for this
   browser, in a cookie, and sends the browser to `url`.
2. The provider sends the browser to the API, which sends it on to your page with `?code=…` (or `?error=no_account`
   or `?error=oauth_failed`). The code works once, for 2 minutes. No session is ever put in a URL.
3. Your server calls `POST /api/visitors/oauth/exchange` with `{ code, binding }` and gets `{ token, visitor }`, as from a
   login. The binding ties the code to the browser that began, so a link someone else started can't sign a visitor in as them.

A visitor is the one with that provider's id, or else the one with the email when the provider says it is verified
(so the email is confirmed), or else a new visitor when `signup` isn't `false`. A new one has no password until they
reset it, and an empty profile: have your site ask for `fields` after the first sign-in. Microsoft's email counts only
with `trustEmail`, as for [the admin](access.md#sign-in-with-google-microsoft-github-apple-or-your-own-provider).

## Keeping the token

Keep the token where it can't be read by other scripts on your site: an `httpOnly` cookie set by your own server,
which calls this API with it. A token in `localStorage` can be stolen by any script that runs on the page. Visitor
tokens are never put in a URL by brace-cms.

## Personal data: export and deletion

For a privacy request (GDPR and the like):

- `GET /api/visitors/me/export` gives a signed-in visitor everything kept about them as JSON: the account, profile,
  linked providers, and their [form submissions](forms.md), both those sent while signed in and those that have their
  email address in a field. No password hash or token is in it. With the [shop](shop.md#privacy), it also has their
  orders and checkouts.
- `DELETE /api/visitors/me` deletes the account, its sessions, links and provider ids, and those submissions. The
  shop's orders stay, as the owner must keep them, without the link to the account. It takes
  `{ "password": … }` again, or, for someone who has none (they signed in through a provider), a session started
  in the last 10 minutes (`403 sign_in_again` otherwise).
- Admins do the same from the Visitors page (or `GET /api/visitors/<id>/export` and `DELETE /api/visitors/<id>`), for a
  request that comes by email.

Each request is in the [audit log](access.md#audit-log) as `privacy.export` or `privacy.delete`, without the data.
Visitors don't write entries, so there is nothing to keep with the author removed; if your own hooks store a visitor's
data elsewhere, they have to remove it. The shop's orders are part of the export and are kept, unlinked, when the account
is deleted; see [Privacy in the shop](shop.md#privacy).

## In the admin

Admins see **Visitors** under Settings (when `visitors` is set): search by email, disable (which ends their sessions
at once) and delete. The export is at `/api/visitors/<id>/export`.
