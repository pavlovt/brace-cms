# Security of sign-in

What the login code of brace-cms does, and what was checked in a review of all of it: the password login, two-factor
login, invites and API keys, and the sign-in links, providers, passkeys and visitor accounts. It was done by reading
the code and writing tests for what could go wrong; it was not an outside audit, and none of the providers, authenticators
or mail servers were tried for real. Report a problem you find with a way to repeat it.

## What is checked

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

## Found and fixed in the review

- A visitor's login counted every attempt toward the limit, so five good sign-ins in a quarter of an hour locked them out.
  Now only failures count.
- Someone could sign up with another person's address and a password they chose. If the owner then proved the address through a
  provider or a sign-in link, the account came with the attacker's password. Now that password is removed, and the
  sessions with it. (If the owner confirms the address with the link of the sign-up email itself, the account is theirs
  but the password is still the one chosen at sign-up; sites that care can send people to choose a password on that page.)

## Not covered

SAML. Alerts for an unusual sign-in. Limits kept across restarts or
several servers: the counters are in memory, so each process has its own.
