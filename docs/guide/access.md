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
scrypt; sessions last 30 days. After 5 failed logins an email is locked for 15 minutes.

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
| `editor` | All content: create, edit, delete, publish, schedule, releases, and the media library. |
| `author` | Read all content, create entries, edit their own, and delete their own while unpublished. Upload files. No publishing, schedules or releases. |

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
collection, since a release can hold any entry. A role that is removed from the config can do
nothing until its users get another one.

## API keys

Create keys in the admin, under **API keys**. A key is shown once, when it is created; only a
hash is stored. Each key is read-only or read-write, and can be limited to some collections; only a
read-write key for every collection may upload files. Keys don't have roles: they can't manage
users, keys, webhooks, backups or releases; only an admin can.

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
