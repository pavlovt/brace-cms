# API reference

Every endpoint of the REST API. All paths are under the server's address, such as
`http://localhost:4000`.

## Conventions

- Send a token in `Authorization: Bearer <token>`: a session, an API key or a preview token.
  Which one can do what is in [access](access.md).
- Bodies are JSON, except uploads.
- `401`: a token is needed, or the one sent is unknown or expired. `403`: the token doesn't allow
  this. `404`: not found. `409`: not possible in this state, such as changing a published release.
- Invalid input gives `400` with the problems per field:

```json
{ "error": "invalid", "issues": { "title": ["Required"], "links.0.url": ["Must be a URL starting with http:// or https://"] } }
```

## Entries

| Request | Does |
|---|---|
| `GET /api/collections` | The content model: the collections the caller may read. |
| `GET /api/:collection` | A page of published entries: `{ docs, total, page, limit }`. |
| `GET /api/:collection/:id` | One published entry. |
| `POST /api/:collection` | Creates an entry as a draft. `?publish=1` publishes it too. |
| `PATCH /api/:collection/:id` | Changes the fields sent, in the draft. `null` clears an optional field; a group, array or blocks field is replaced whole. `?publish=1` publishes the result. |
| `DELETE /api/:collection/:id` | Deletes the entry, its history and its schedule. |

Reading takes these queries:

| Query | Does |
|---|---|
| `draft=1` | Drafts instead of published entries, each with a `status`. Needs a session, a read-write key or a preview token. |
| `depth=1` | Fills in relations and uploads, at any depth. Relations to collections the caller can't read stay ids. |
| `limit`, `page` | Up to 100 per page; 20 by default. |
| `sort` | A field name, or `createdAt`, `updatedAt`, `publishedAt`; `-` in front for descending. Default `-updatedAt`. |
| `q` | Searches the title field. |

Every entry has `id`, `createdAt`, `updatedAt` and `publishedAt`.

### Singletons

| Request | Does |
|---|---|
| `GET /api/:single` | The entry. `404` until it is saved, or until it is published without `draft=1`. |
| `PATCH /api/:single` | Creates the entry the first time (every required field needed), then changes it. |

A singleton's other paths below drop the `:id`: `/api/settings/publish`, `/api/settings/versions`
and so on.

## Publishing

| Request | Does |
|---|---|
| `POST /api/:collection/:id/publish` | Makes the draft the published version. |
| `POST /api/:collection/:id/unpublish` | Removes the published version; the draft stays. |
| `GET /api/:collection/:id/versions` | The history, newest first: `id`, `kind` (`save`, `publish`, `restore`, `autosave`), `author`, `createdAt`. |
| `GET /api/:collection/:id/versions/:version` | One version, with its `data`. |
| `POST /api/:collection/:id/versions/:version/restore` | Makes that version the draft. |
| `GET /api/:collection/:id/schedule` | The entry's pending publish and unpublish. |
| `POST /api/:collection/:id/schedule` | `{ action: 'publish' \| 'unpublish', at }`, with `at` an ISO time in the future. |
| `DELETE /api/:collection/:id/schedule/:schedule` | Cancels one. |
| `GET /api/schedules` | Everything pending, soonest first. Session only. |
| `POST /api/:collection/:id/preview` | `{ url, token, expiresAt }`: a preview link for collections with a `preview` function. |

`PATCH …?autosave=1` saves like any `PATCH`, marks the version as an autosave, and never
publishes. These need a session or a read-write key, except `/api/schedules`.

### Releases

Session only.

| Request | Does |
|---|---|
| `GET /api/releases` | The releases, with `itemCount`. |
| `POST /api/releases` | `{ name }` creates an open release. |
| `GET /api/releases/:id` | A release with its `items`, each with the entry's `title` and `status`. |
| `PATCH /api/releases/:id` | `{ name }` renames it. |
| `DELETE /api/releases/:id` | Deletes an open release; a published one is kept. |
| `POST /api/releases/:id/items` | `{ collection, id, action }` adds an entry, or changes its action. |
| `DELETE /api/releases/:id/items/:collection/:entry` | Removes an entry. |
| `POST /api/releases/:id/publish` | Publishes it now. |
| `POST /api/releases/:id/schedule` | `{ at }` publishes it at that time. |
| `DELETE /api/releases/:id/schedule` | Removes the time. |
| `GET /api/:collection/:id/releases` | The open releases an entry is in. |

## Media

| Request | Does |
|---|---|
| `GET /api/media` | A page of files, newest first. `q` (name or alt text), `type` (`image/*` or an exact type), `ids` (comma-separated), `limit` (up to 100), `page`. |
| `GET /api/media/:id` | One file's details. |
| `POST /api/media` | Uploads `multipart/form-data` with a `file`, and optionally `alt`. `413` over the size limit. |
| `PATCH /api/media/:id` | Changes `alt`, `focalX` and `focalY` (0 to 1, or `null`). |
| `DELETE /api/media/:id` | Deletes the file. |
| `GET /uploads/:id/:filename` | The file. Takes `w`, `h`, `fit` and `format` for images; see [media](media.md#resized-images). |

Reading needs no token; the rest needs a session or a read-write key that may use `media`.

## Webhooks

Session only. See [webhooks](webhooks.md).

| Request | Does |
|---|---|
| `GET /api/webhooks` | The webhooks, with their secrets. |
| `POST /api/webhooks` | `{ name, url, events, enabled? }` adds one, with a new secret. |
| `PATCH /api/webhooks/:id` | Changes `name`, `url`, `events` or `enabled`. |
| `DELETE /api/webhooks/:id` | Removes it and its deliveries. |
| `POST /api/webhooks/:id/test` | Sends a `ping`. |
| `GET /api/webhooks/:id/deliveries` | The newest 50 deliveries with their tries. |
| `POST /api/webhooks/deliveries/:delivery/resend` | Sends a delivery again. |

## Login and keys

| Request | Does |
|---|---|
| `GET /api/auth/status` | `{ setupRequired }`: whether the first admin is still to be made. |
| `POST /api/auth/setup` | `{ email, password }` makes the first admin and returns `{ token, user }`. Only while there are no users. |
| `POST /api/auth/login` | `{ email, password }` returns `{ token, user }`. `429` with `Retry-After` after 5 failures. |
| `POST /api/auth/logout` | Ends the session in the header. |
| `GET /api/auth/me` | The current user. |
| `GET /api/keys` | The API keys, without the keys themselves. Session only. |
| `POST /api/keys` | `{ name, access: 'read' \| 'write', collections? }` returns the new key, once, in `key`. Session only. |
| `DELETE /api/keys/:id` | Revokes a key. Session only. |

## Backups

Session only. See [deployment](deployment.md#backups).

| Request | Does |
|---|---|
| `GET /api/backups` | The backups: `name`, `size`, `createdAt`. |
| `POST /api/backups` | Makes a backup. |
| `GET /api/backups/:name` | Downloads one. |
