# Access

Who can read and change what: admin users, API keys, public collections and preview tokens.

Every request to the API carries a token in an `Authorization: Bearer <token>` header, or none.

| Token | Who | Can |
|---|---|---|
| none | anyone | Read the published entries of public collections, and media. |
| `bk_…` read-only key | a website | Read published entries of its collections. |
| `bk_…` read-write key | a script, an import | Read and write entries of its collections, drafts included. |
| a session | someone logged in to the admin | Everything. |
| `bp_…` preview token | a site showing a preview | Read drafts and published entries of every collection, for an hour. |

A request without a token that needs one gets `401`; a token that doesn't allow the request gets
`403`; an unknown or expired token gets `401`, even for a public collection.

## Admin users

The first time the admin is opened, it asks for the first admin account. Do that before the
server can be reached by anyone else. Passwords need at least 8 characters and are hashed with
scrypt; sessions last 30 days. After 5 failed logins an email is locked for 15 minutes.

Every admin user can do everything for now; roles and per-field access come in 0.5.

## API keys

Create keys in the admin, under **API keys**. A key is shown once, when it is created; only a
hash is stored. Each key is read-only or read-write, and can be limited to some collections
(including `media` for uploads). Keys can't manage keys, webhooks, backups or releases; only
someone logged in to the admin can.

```sh
curl -H "Authorization: Bearer bk_…" https://cms.example.com/api/authors
```

A read-only key can't read drafts, so it is safe to put in a website's code. Revoke a key in the
admin, and it stops working at once.

## Public collections

```ts
{ slug: 'posts', access: { read: 'public' }, fields: [/* … */] }
```

Anyone can read the published entries of a public collection without a key. Writing, and reading
drafts, still need one. With `depth=1`, relations to collections the caller can't read stay ids.

## Preview tokens

A preview link carries a `bp_…` token that reads drafts of every collection for an hour and does
nothing else: no writing, no history, no keys. It is signed with a secret kept in the database,
so it can't be made up or extended, but it can't be revoked either; it expires. See
[publishing](publishing.md#preview).
