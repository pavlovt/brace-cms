# brace-cms

A small headless CMS in one process. You describe your content in a TypeScript file, and
brace-cms serves a REST API and an admin UI for it, with the data in a single SQLite file.

- **Content model in code:** collections with text, textarea, number, true/false, date, select
  and relation fields.
- **REST API:** list, read, create, update and delete, with paging, sorting, search and
  relations filled in on request.
- **Admin UI:** lists, generated edit forms and validation, in English, Bulgarian and Arabic.
  It is written in [BraceML](https://github.com/pavlovt/braceml).
- **Login and API keys:** admin accounts with scrypt-hashed passwords and a first-run screen;
  read-only or read-write API keys for websites and scripts; collections that anyone can read.
- **SQLite:** Node's built-in `node:sqlite`, so there is nothing native to install.

Needs Node 24 or later. MIT licensed.

## Start

```sh
npm install brace-cms
```

Create `cms.config.ts` in your project:

```ts
import { defineConfig } from 'brace-cms';

export default defineConfig({
	collections: [
		{
			slug: 'authors',
			labels: { singular: 'Author', plural: 'Authors' },
			useAsTitle: 'name',
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'bio', type: 'textarea' },
			],
		},
		{
			slug: 'posts',
			labels: { singular: 'Post', plural: 'Posts' },
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true, maxLength: 200 },
				{ name: 'publishedOn', type: 'date' },
				{ name: 'category', type: 'select', options: [{ value: 'news' }, { value: 'guide' }] },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
	],
});
```

Then run:

```sh
npx brace-cms
```

The admin is at http://localhost:4000 and the API at http://localhost:4000/api. Node runs the
`.ts` config directly, so use only syntax that can be stripped (types, not `enum`).

The first time you open the admin, it asks you to create the first admin account. Do that
before the server is reachable by anyone else: until then, whoever opens it first gets the account.

## Options

| Option | Environment | Default |
|---|---|---|
| `-c, --config <file>` | | `cms.config.ts`, `.mts`, `.js` or `.mjs` |
| `-p, --port <port>` | `PORT` | `4000` |
| `--db <file>` | `CMS_DB` | `data/cms.db` |
| | `ORIGIN` | Taken from the request. Set it if a proxy changes the host. |

Behind a TLS proxy, pass `X-Forwarded-Proto: https`.

## Fields

| Type | Stored as | Options |
|---|---|---|
| `text` | string | `maxLength` |
| `textarea` | string | |
| `number` | number | `min`, `max` |
| `boolean` | `true` or `false` | |
| `date` | `YYYY-MM-DD` | |
| `select` | one of the option values | `options: [{ value, label? }]` |
| `relation` | an entry id, or a list with `many: true` | `to: '<collection slug>'`, `many` |

Every field takes `label` and `required`. `id`, `createdAt`, `updatedAt` and `status` are
reserved names.

## Collections

| Option | Does |
|---|---|
| `slug` | The name in API paths: `/api/<slug>`. Lowercase letters, digits and `-`. `collections`, `auth`, `keys`, `login`, `setup` and `backups` are taken. |
| `labels` | `{ singular, plural }` for the admin. |
| `useAsTitle` | The field shown as the entry's title. |
| `access` | `{ read: 'public' }` lets anyone read the collection without a key. Writing always needs one. |
| `fields` | See above. |

## API keys

Create keys in the admin, under **API keys**. A key is shown once, when it is created; only a
hash is stored. Each key is read-only or read-write, and can be limited to some collections.
Send it like a session token:

```sh
curl -H "Authorization: Bearer bk_..." http://localhost:4000/api/posts
```

A key can't create or revoke keys; only someone logged in to the admin can.

## API

Requests send a session token or an [API key](#api-keys) in an `Authorization: Bearer <token>`
header. Without one, only `/api/auth` and public collections answer; the rest return `401`. A
token that doesn't allow the request gets `403`, and an unknown or expired one `401`.

| Request | Does |
|---|---|
| `GET /api/auth/status` | `{ "setupRequired": true }` while there are no users yet. |
| `POST /api/auth/setup` | `{ email, password }` creates the first admin and returns `{ token, user }`. Only works while there are no users. Passwords need at least 8 characters. |
| `POST /api/auth/login` | `{ email, password }` returns `{ token, user }`. Sessions last 30 days. After 5 failed attempts the email is locked for 15 minutes (`429`, with `Retry-After`). |
| `POST /api/auth/logout` | Ends the session in the `Authorization` header. |
| `GET /api/auth/me` | The current user. |
| `GET /api/keys` | The API keys (without the keys themselves). Session only. |
| `POST /api/keys` | `{ name, access: 'read' \| 'write', collections? }` returns the new key, once, in `key`. Session only. |
| `DELETE /api/keys/:id` | Revokes a key. Session only. |
| `GET /api/collections` | The content model: the collections the caller may read. |
| `GET /api/:collection` | A page of entries. `limit` (max 100), `page`, `sort=name` or `sort=-name`, `q` (searches the title field), `depth=1` (fills in relations the caller may read; others stay ids). |
| `GET /api/:collection/:id` | One entry. Takes `depth=1`. |
| `POST /api/:collection` | Creates an entry. |
| `PATCH /api/:collection/:id` | Changes the fields sent. `null` clears an optional field. |
| `DELETE /api/:collection/:id` | Deletes an entry. |

Invalid input returns `400` with `{ "error": "invalid", "issues": { "field": ["message"] } }`.

Drafts and publishing are next on the roadmap.
