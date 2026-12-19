# Access

Who can read and change what: users and their roles, API keys, public collections and preview tokens.

Every request to the API carries a token in an `Authorization: Bearer <token>` header, or none.

| Token | Who | Can |
|---|---|---|
| none | anyone | Read the published entries of public collections, and media. |
| `bk_…` read-only key | a website | Read published entries of its collections. |
| `bk_…` read-write key | a script, an import | Read and write entries of its collections, drafts included. |
| a session | someone logged in to the admin | What their [role](#roles) allows. |
| `bp_…` preview token | a site showing a preview | Read drafts and published entries of every collection, for an hour. |

A request without a token that needs one gets `401`; a token that doesn't allow the request gets
`403`; an unknown or expired token gets `401`, even for a public collection.

## Users and roles

The first time the admin is opened, it asks for the first admin account. Do that before the
server can be reached by anyone else. Passwords need at least 8 characters and are hashed with
scrypt; sessions last 30 days. After 5 failed logins or codes an email is locked for 15 minutes.

Admins add everyone else under **Users**: enter an email and a role, and the admin makes an
invite link. brace-cms sends no email, so pass the link on yourself. It works once, for 7 days,
and the person opening it picks their own password. **Reset password** makes the same kind of
link for an existing user; using it ends their other sessions. A new link for an email replaces
the one before, and an open link can be revoked.

Admins can change a user's role or remove them. Removing a user ends their sessions and keeps
their entries. There is always at least one admin: the last one can't be removed or given
another role.

### Roles

| Role | Can |
|---|---|
| `admin` | Everything, including users, API keys, webhooks and backups. |
| `editor` | All content: create, edit, delete, publish, schedule, releases, the media library and [form](forms.md) submissions. |
| `author` | Read all content, create entries, edit their own, and delete their own while unpublished. Upload files. No publishing, schedules or releases. |

A role of your own reads form submissions only with `forms: true`, and purges the CDN's cache (see
[the API](api.md#purging-the-cache)) only with `cache: true`. Admins may; editors and authors may not.

With `flags` in the config, editors and authors only read the `feature-flags` collection: changing a
[feature flag](flags.md) takes an admin, a role of your own that lists `feature-flags`, or an API key whose
collections include it.

An entry belongs to the user who created it (`createdBy` in drafts). Entries made with an API key,
and entries from before 0.4.3, belong to no one, so authors can't change them. Users from before
0.4.3 become admins.

Roles of your own go in the config, next to the built-in ones:

```ts
export default defineConfig({
	collections: [/* … */],
	roles: {
		translator: {
			label: 'Translator',
			collections: { posts: ['update'], pages: ['update'] },
		},
	},
});
```

The actions are `read`, `create`, `update`, `delete` and `publish`; any of them also lets the role
read the collection's drafts and history. Collections it doesn't list are hidden from it, except
for reading the published entries of a public collection, as anyone can. `media: true` lets the
role upload and change files. Releases and `GET /api/schedules` need `publish` on every
collection, since a release can hold any entry, except `feature-flags`, which releases don't hold. A role that is removed from the config can do
nothing until its users get another one.

[Automations](automations.md) make their changes as a role named in each.

## Two-factor login

A user can add a second step to their password: a 6-digit code from an authenticator app (TOTP,
RFC 6238), such as Google Authenticator, Microsoft Authenticator, Apple Passwords, 1Password or
Bitwarden. Under **Account**, choose **Set up**, scan the QR code (or type the key) and enter the code
the app shows, and their password again. Logging in then asks for the code after the password. Turning it off also asks for the password. Both end the user's other sessions. A code is accepted for 30
seconds either side of its time, and only once.

Turning it on gives 10 **backup codes** for when the app isn't at hand. Each works once, they are
shown only then, and you can replace them under Account. Wrong codes count toward the same limit as
wrong passwords: 5 in 15 minutes. A password reset link still asks for the code.

An admin can **require two-factor login for everyone** on the Users page, after turning it on for
their own account. Users without it can then only set it up. API keys and preview tokens aren't
affected.

An admin can also reset another user's two-factor login on the Users page, for a lost phone. If the
last admin is locked out, run this where the database is:

```bash
npx brace-cms reset-two-factor you@example.com
```

The secrets are stored in the database, so keep backups as safe as the database itself. All this
covers brace-cms's own password login.

## Forgot password, and sign-in links

With `email` and `url` in the config, the login page offers "Email me a reset link". The link is made from
`url` (the public address of the admin, such as `https://cms.example.com`, with no path), never from the request,
which anyone could write the host of:

```ts
defineConfig({
	url: 'https://cms.example.com',
	email: { from: 'cms@example.com', smtp: { host: 'smtp.example.com', port: 587 } },
	auth: { magicLinks: true }, // optional: also "Email me a sign-in link"
	collections: [ … ],
})
```

- A link works once and expires: a reset after 30 minutes, a sign-in link after 15. Only a hash of it is stored.
- A reset sets the password and ends every session of that user. It doesn't sign in.
- A sign-in link replaces the password, not [two-factor login](#two-factor-login): the code is still asked for.
- Asking for a link gives the same answer whether or not the email has an account, and it is limited to 5 an hour
  for an email and 20 an hour for an address, so it can't be used to find out who has one.
- The link opens a page of the admin that asks you to press a button, so a mail scanner that opens links
  doesn't use it up.

## Sign in with Google, Microsoft, GitHub, Apple or your own provider

```ts
defineConfig({
	url: 'https://cms.example.com',
	auth: {
		defaultRole: 'editor', // a new user's role; leave out to let only existing users sign in
		providers: {
			google: { type: 'google', clientId: '…', clientSecret: '…' },
			microsoft: { type: 'microsoft', clientId: '…', clientSecret: '…', tenant: 'your-tenant-id' },
			github: { type: 'github', clientId: '…', clientSecret: '…' },
			apple: { type: 'apple', clientId: '…', teamId: '…', keyId: '…', privateKey: '-----BEGIN PRIVATE KEY-----…' },
			okta: { type: 'oidc', issuer: 'https://example.okta.com', clientId: '…', clientSecret: '…', label: 'Company login' },
		},
	},
	collections: [ … ],
})
```

Install `oauth4webapi` next to brace-cms (`npm install oauth4webapi`): it does the OAuth and OIDC checks (PKCE,
state, nonce, the ID token's signature), and is loaded only when a provider is configured.

At each provider, register the redirect address `<url>/login/oauth/<name>/callback`, such as
`https://cms.example.com/login/oauth/google/callback`. For Apple it is `<url>/api/auth/oauth/apple/callback`, as Apple
posts its answer, and it needs https.

Who signs in is matched to a user:

1. By the provider's own id for the person, once they have signed in before.
2. By email, **only if the provider says the email is verified**. Google, GitHub and OIDC providers that send
   `email_verified` do. Microsoft's email isn't proof, since it is whatever the account says (the "nOAuth" attack), so
   it is trusted only with `trustEmail: true`, for a tenant you control. Without it, sign in first and link
   Microsoft to your account.
3. Otherwise a new user with `defaultRole`, who has no password. Without `defaultRole` the person is refused.

[Two-factor login](#two-factor-login) still applies to a user who has turned it on. A user can link a provider to
their own account while signed in, and unlink it, on the Account page of the admin, or with `POST /api/auth/oauth/<name>/start` (`{ "link": true }`) and
`DELETE /api/auth/identities/<name>` with `{ password }` (which also ends the account's other sessions); `GET /api/auth/identities` lists them. Only SSO through OIDC is built in; SAML isn't.

## Passkeys

```ts
defineConfig({
	auth: { passkeys: { rpId: 'cms.example.com', origins: ['https://cms.example.com'] } },
	collections: [ … ],
})
```

Install `@simplewebauthn/server` next to brace-cms (`npm install @simplewebauthn/server`), which checks the
binary formats and signatures. `rpId` is the domain the admin is on (a parent domain also works), and `origins`
the addresses it is reached at; a passkey made for one domain doesn't work on another, which is what keeps it from
being phished. Passkeys need https, except on `localhost`.

Users add passkeys on their Account page, where they type their password again to confirm (a user with no password needs
a session started in the last 10 minutes; removing one asks the same, and ends the user's other sessions), and a password reset removes them, so a passkey added from a stolen session
doesn't stay. The login page then offers "Sign in with a passkey", with no email to type.
A passkey asks for the person's fingerprint, face or device PIN, so it counts as two factors: signing in with one
doesn't ask for the code of [two-factor login](#two-factor-login). The password still works unless
`auth.passwordLogin` is `false`. Sign-in options and attempts are limited per address, and a passkey whose counter
doesn't go up (a sign it was copied) is refused. When two-factor login is on, the code step also offers a passkey in place of the code: the passkey has to be one of the
user who gave the password, and a wrong answer doesn't count toward the lock on the email, since a signature can't be
guessed.

## API keys

Create keys in the admin, under **API keys**. A key is shown once, when it is created; only a
hash is stored. Each key is read-only or read-write, and can be limited to some collections; only a
read-write key for every collection may upload files. A key for every collection reads the
[feature flags](flags.md) but changes them only when its collections name `feature-flags`. Keys don't have
roles: they can't manage users, keys, webhooks, backups or releases; only an admin can.

```sh
curl -H "Authorization: Bearer bk_…" https://cms.example.com/api/authors
```

A read-only key can't read drafts, so it is safe to put in a website's code. Revoke a key in the
admin, and it stops working at once.

### The `environment` option

A key made with `environment: true` (set in `POST /api/keys`) may read the status of the
environment: the names of the environment variables, whether each is set or missing, the values that aren't
secret, and the settings of the CMS. Nothing else changes: the key reads and writes only what its own `access` and
`collections` allow. Only an admin can make such a key, and the audit log notes the option
(`key.create`, `environment`).

Treat it as a credential of its own and give it to one job only: `brace-cms config diff`, which compares two
installs. Don't put it in a website's code, don't use it for other requests, and revoke it when the job is done.
Make it read-only and limit it to one small collection; the option doesn't depend on the collections.

## Public collections

```ts
{ slug: 'posts', access: { read: 'public' }, fields: [/* … */] }
```

Anyone can read the published entries of a public collection without a key. Writing, and reading
drafts, still need one. With `depth`, relations to collections the caller can't read stay ids. With `?draft=1`, a related entry is filled in as a draft only when you may read that collection's drafts; otherwise you get its published copy, or `null` if it was never published.

## Access rules

Rules are functions in the config that narrow what a role or an API key allows. A request must
pass both: a rule can't give a role something the role doesn't have. Rules may be `async`.

```ts
{
	slug: 'posts',
	access: {
		read: 'public',
		create: ({ user, data }) => data.category !== 'news' || user?.role === 'admin',
		update: ({ user, doc }) => user?.role !== 'author' || doc.createdBy === user.id,
		delete: ({ key }) => key === null,
		publish: ({ user }) => user?.role === 'admin',
	},
	fields: [
		{ name: 'notes', type: 'textarea', access: { read: ({ user }) => user !== null } },
		{ name: 'price', type: 'number', access: { update: ({ user }) => user?.role === 'admin' } },
	],
}
```

Every rule gets `user` (`{ id, email, role }`, or null) and `key` (`{ name, access }`, or null). Both
are null for a request without a token, so write `user?.role` rather than `user.role`.

| Rule | Also gets | Decides |
|---|---|---|
| `read` | | Everything in the collection: reading, history and writing. Instead of `'public'`, a rule decides alone for requests without a token: `() => true` makes the collection public. |
| `create` | `data` | Making an entry. `data` is the entry to be made, and empty when the admin asks ahead for its New button. |
| `update` | `doc`, `data` | Saving, autosaving and restoring. `doc` is the draft now; `data` is the draft as it would be. |
| `delete` | `doc` | Deleting. |
| `publish` | `doc` | Publishing, unpublishing, and scheduling either. |

`doc` is the entry's draft, with `id`, `status`, `createdBy` and its dates. The `read` rule gets no
`doc`, so it can't hide some entries of a collection and not others; that comes with filters in
0.6. Rules don't apply to preview tokens, which read drafts for an hour and nothing else.

### Field rules

Top-level fields can have `read` and `update` rules, each called with `{ user, key, doc }`. `doc` is
the entry being returned or changed, and null while it is being created.

- A field that can't be read is left out of every response for that caller: lists, single
  entries, drafts, old versions, and entries filled in with `depth`. Field rules apply to
  preview tokens too, as `user` and `key` null, so a preview shows what the public sees.
- A field that can't be changed keeps its value: values sent for it are ignored, not refused, and
  restoring an old version keeps the current value. A field that can't be read can't be changed
  either.
- Webhooks always carry every field, since they go from server to server.
- Sorting and `q` still use a hidden field. `search` never looks in a field with a `read` rule.
- Filtering on a field with a `read` rule is refused with a `400`.

`GET /api/:collection/:id/access` tells the caller what it may do with an entry, and the admin
uses it to hide the buttons and fields the rules refuse; see the [API reference](api.md#access).

## Audit log

Every change is logged: who made it, when, what it touched, and the address and browser it came
from. Reading isn't logged. Admins see the log under **Audit log**, and the editor's **Activity**
link shows the log of one entry.

- **Entries:** created, updated, autosaved, restored, published, unpublished, moved to a stage,
  deleted, scheduled, and preview links made. An update lists the fields that changed, not their
  values, which the history keeps. A run of autosaves by one person on one entry is one row,
  whose time moves forward.
- **Media, releases, users, API keys, webhooks and backups:** every change. A key's secret is
  never logged.
- **Logins:** successful and failed ones, and logouts.
- **The server itself:** scheduled publishes and releases, as "Scheduled by …".

The admin calls the API from its own server, so it sends the browser's address itself, which the
API trusts for that call only. Anyone else's `X-Forwarded-For` counts only with `trustProxy`; behind
your own proxy, see [deployment](deployment.md#behind-a-proxy).
Rows are kept for 365 days; set `audit: { days }` in the config to change that.

## Preview tokens

A preview link carries a `bp_…` token that reads drafts of every collection for an hour and does
nothing else: no writing, no history, no keys. It is signed with a secret kept in the database,
so it can't be made up or extended, but it can't be revoked either; it expires. See
[publishing](publishing.md#preview).

## Outside logins

`auth.resolveUser` in the config says who a request is from, for a login proxy in front of brace-cms
or the app it is mounted in:

```ts
auth: {
	resolveUser: ({ request }) => {
		const email = request.headers.get('cf-access-authenticated-user-email');
		return email ? { email, role: 'editor' } : null;
	},
	passwordLogin: false, // leave out to keep brace-cms's own login too
},
```

It returns `{ email, role?, id? }` or `null`. A user in the admin with the same email is that user,
with the role set there. Anyone else needs a `role` it knows, or gets `403` `no_role`; nothing is
stored for them. It is asked after API keys and before the session, gets the headers and not the body,
and has 5 seconds. Roles, access rules and the audit log apply as usual. Two-factor login is the
outside login's job. A request that changes something and comes from another origin is not signed in
this way. Behind a proxy that handles TLS, set [`trustProxy`](deployment.md#behind-a-proxy), or the
check takes an `https` page for another origin and refuses it.

**Trust only what the proxy alone can send.** A header such as an email is worth something only when
nobody can reach brace-cms except through the proxy, and the proxy replaces what the browser sent.
Otherwise verify a signed token.

| In front | Header | Make sure |
|---|---|---|
| Cloudflare Access | `Cf-Access-Jwt-Assertion` (verify it) or `Cf-Access-Authenticated-User-Email` | the origin only accepts Cloudflare, for example through a tunnel |
| Tailscale Serve | `Tailscale-User-Login` | brace-cms listens on loopback only |
| oauth2-proxy | `X-Forwarded-Email` | only oauth2-proxy can reach the port |
