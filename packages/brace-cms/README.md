# brace-cms

A small headless CMS in one process. You describe your content in a TypeScript file, and
brace-cms serves a REST API and an admin UI for it, with the data in a single SQLite file.

- **Content model in code:** collections with text, textarea, number, true/false, date, select
  and relation fields.
- **REST API:** list, read, create, update and delete, with paging, sorting, search and
  relations filled in on request.
- **Admin UI:** lists, generated edit forms and validation, in English, Bulgarian and Arabic.
  It is written in [BraceML](https://github.com/pavlovt/braceml).
- **Login:** admin accounts with scrypt-hashed passwords, sessions, and a first-run screen that
  creates the first admin.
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

## API

Every request except those under `/api/auth` needs a session token in an
`Authorization: Bearer <token>` header. Without one, the API returns `401`.

| Request | Does |
|---|---|
| `GET /api/auth/status` | `{ "setupRequired": true }` while there are no users yet. |
| `POST /api/auth/setup` | `{ email, password }` creates the first admin and returns `{ token, user }`. Only works while there are no users. Passwords need at least 8 characters. |
| `POST /api/auth/login` | `{ email, password }` returns `{ token, user }`. Sessions last 30 days. After 5 failed attempts the email is locked for 15 minutes (`429`, with `Retry-After`). |
| `POST /api/auth/logout` | Ends the session in the `Authorization` header. |
| `GET /api/auth/me` | The current user. |
| `GET /api/collections` | The content model. |
| `GET /api/:collection` | A page of entries. `limit` (max 100), `page`, `sort=name` or `sort=-name`, `q` (searches the title field), `depth=1` (fills in relations). |
| `GET /api/:collection/:id` | One entry. Takes `depth=1`. |
| `POST /api/:collection` | Creates an entry. |
| `PATCH /api/:collection/:id` | Changes the fields sent. `null` clears an optional field. |
| `DELETE /api/:collection/:id` | Deletes an entry. |

Invalid input returns `400` with `{ "error": "invalid", "issues": { "field": ["message"] } }`.

Sessions are meant for the admin. API keys for websites and scripts, and drafts, are next on the roadmap.
