# API reference

Every endpoint of the REST API. All paths are under the server's address, such as
`http://localhost:4000`. From TypeScript, the [typed client](types.md) reads it with checked fields.

## Conventions

- Send a token in `Authorization: Bearer <token>`: a session, an API key or a preview token. What a
  session may do depends on the user's role; see [access](access.md#roles).
  Which one can do what is in [access](access.md).
- Bodies are JSON, except uploads.
- `401`: a token is needed, or the one sent is unknown or expired. `403`: the token doesn't allow
  this. `404`: not found. `409`: not possible in this state, such as changing a published release.
- A [hook](hooks.md) can stop a change to an entry: `422` `cancelled` with its `reason`, or `500`
  `hook_failed` with `saved` (whether the change was kept anyway). An entry that changed while the hooks or
  the request's own checks ran gives `409` `conflict` (`412` `stale` with `If-Match`; see
  [below](#not-overwriting-each-other)), and nothing is written.
- Invalid input gives `400` with the problems per field:

```json
{ "error": "invalid", "issues": { "title": ["Required"], "links.0.url": ["Must be a URL starting with http:// or https://"] } }
```

`issues` is the same for every client. The answer also has `details` when some messages have a code: for each path
a list in the same order as its messages, with `{ "code": "min_rows", "min": 2 }` (the code and the parameters the
message was made from) or `null` for a message without one, such as your own `validate` text. A client can show the
code in another language; the admin does, in English, Bulgarian and Arabic, and falls back to the English text for a
code it doesn't know. The codes are `required`, `unknown_field`, `not_object`, `not_list`, `not_text`, `not_number`,
`not_boolean`, `not_date`, `invalid_date`, `not_datetime`, `invalid_datetime`, `invalid_option` (`options`),
`min_value` (`min`), `max_value` (`max`), `max_length` (`max`), `min_rows`, `min_blocks` (`min`), `max_rows`,
`max_blocks`, `max_tags` (`max`), `invalid_block` (`blocks`), `not_entry_id`, `not_entry_ids`, `not_media_id`,
`not_media_ids`, `not_tag_list`, `not_embed`, `invalid_rich_text` (`reason`), `invalid_slug`, `invalid_email`,
`invalid_url`, `invalid_color`, `not_money_amount`, `invalid_currency`, `wrong_currency` (`currency`), `money_min` (`min`, `currency`),
`money_max` (`max`, `currency`), `not_unique`, `no_file` (`id`), `file_type` (`filename`, `types`), `needs_alt`
(`filename`) and `no_entry` (`collection`, `id`). `CmsError` of `@brace-cms/schema/client` has them as `details`.

## Entries

| Request | Does |
|---|---|
| `GET /api/collections` | The content model: the collections the caller may read. |
| `GET /api/:collection` | A page of published entries: `{ docs, total, page, limit, next }`. See [paging](#paging). |
| `GET /api/:collection/:id` | One published entry. |
| `POST /api/:collection` | Creates an entry as a draft. `?publish=1` publishes it too. |
| `PATCH /api/:collection/:id` | Changes the fields sent, in the draft. `null` clears an optional field; a group, array or blocks field is replaced whole. `?publish=1` publishes the result. |
| `DELETE /api/:collection/:id` | Deletes the entry, its history and its schedule. `409` `{ error: 'referenced', total }` while other entries point to it; `?force=1` deletes it anyway. |
| `GET /api/:collection/:id/references` | The entries that point to it, drafts included, for those who may read drafts: `{ docs: [{ collection, id, title, status, fields }], total }`. `total` also counts the entries you can't read; `docs` holds at most 100. |

Reading takes these queries:

| Query | Does |
|---|---|
| `draft=1` | Drafts instead of published entries, each with a `status` and `createdBy`, and a `stage` in a collection with a workflow. Needs a session whose role reads the collection, a read-write key or a preview token. |
| `stage` | With `draft=1`, only the entries at that workflow stage. |
| `depth` | `1` to `3`: fills in relations and uploads, wherever they are in the entry. `2` also fills in those of the related entries, `3` one level more. Relations to collections the caller can't read stay ids. With `draft=1`, a related entry is filled in as a draft only when the caller may read that collection's drafts; otherwise it is the published copy, or `null` if it was never published. Default `0`. |
| `select` | Only these fields, comma-separated: `select=title,slug`. `id` is always there. Related entries come whole. |
| `where[field][op]` | On lists, only the entries that match; see [filtering](#filtering). |
| `locale`, `fallback` | The language to read, and the one to use where it has no value; see [languages](#languages). |
| `limit`, `page` | Up to 100 per page; 20 by default. |
| `sort` | A field name, or `createdAt`, `updatedAt`, `publishedAt`; `-` in front for descending. Default `-updatedAt`. A [money](content-model.md#money) field is sorted by its amount, also as `price.amount`; `price.currency` sorts by the currency. |
| `q` | On lists, entries whose title field has this text in it. |
| `search` | On lists, full-text search; see [search](#search). |

Every entry has `id`, `createdAt`, `updatedAt` and `publishedAt`. Fields the caller may not read, by
the collection's [field rules](access.md#field-rules), are left out.

### Paging

`page` and `limit` (at most 100) give pages by number, and the cost grows with the page: page 5,000 reads the
4,999 before it. For a long list, ask by cursor instead. Every list answers with `next`, an opaque string (don't
build or read it) for the entries after this page, or `null` at the end:

```
GET /api/posts?sort=-publishedAt&limit=50
GET /api/posts?sort=-publishedAt&limit=50&after=<next>
```

Use the same `sort`, filters and `locale` for each request. `after` can't be combined with `page`, nor with a
`search` that has no `sort`, whose order is by match. Entries added meanwhile show up only if they sort after the
cursor.

`total` counts every match, which reads all of them. `?total=0` leaves it out (`total: null`) for lists where
you only walk forward. With the typed client, `after` and `total: false` are options, and `next` is in the result.

### Filtering

`where[field][operator]=value` narrows a list. Several conditions must all hold:

```
/api/posts?where[category][in]=news,guide&where[readingTime][lte]=5
```

| Fields | Operators |
|---|---|
| text, textarea, slug, email, url, color | `eq`, `ne`, `in`, `nin`, `contains`, `exists` |
| select | `eq`, `ne`, `in`, `nin`, `exists` |
| number, date, datetime, and `createdAt`, `updatedAt`, `publishedAt` | `eq`, `ne`, `in`, `nin`, `lt`, `lte`, `gt`, `gte`, `exists` |
| boolean | `eq`, `ne`, `exists` |
| relation or upload with one value, and `id` | `eq`, `ne`, `in`, `nin`, `exists` |
| relation or upload with `many` | `contains` (has this id), `in` (has any of these), `nin` (has none), `exists` |
| rich text, json, group, array, blocks, and a money field itself | `exists` |
| `price.amount` of a [money](content-model.md#money) field | as number, but a whole number of the smallest unit |
| `price.currency` of a money field | as text; a code is matched in capitals |

- `in` and `nin` take up to 100 values, separated by commas, so a value can't hold a comma.
- `exists=true` or `false`. An empty text or list counts as no value. `ne` and `nin` also match
  entries without a value.
- `contains` ignores the case of English letters only, as `q` does.
- A date is `YYYY-MM-DD`; a time is any ISO 8601 form.
- Filters read the published copy unless `draft=1`, where `updatedAt` is when the draft changed.
  Otherwise it is when the published content changed.
- Only top-level fields can be filtered, not those inside groups or related entries. A field with a
  [read rule](access.md#field-rules) can't be filtered on.
- Anything else is a `400` with issues keyed by the query, such as
  `{ "error": "invalid", "issues": { "where[views][gt]": ["Unknown field \"views\""] } }`.

Singletons ignore `where`.

### Caching

Published reads (one entry or a list) carry a weak `ETag` and answer a matching `If-None-Match` with `304`, so a
client or CDN that revalidates gets no body. They are `Cache-Control: private, no-cache` and `Vary: Authorization`.

So is every other answer to a caller who sent a token or is signed in by another way, and every answer of the
sign-in routes, unless it says more (secrets and exports are `private, no-store`): a shared cache never keeps what
one person was told.

To let a CDN or browser keep a public collection without asking each time, set `cache` on it:

```ts
{ slug: 'posts', access: { read: 'public' }, cache: { maxAge: 60 }, fields: [ … ] }
```

Requests without a token then get `Cache-Control: public, max-age=60`. Requests with a token, and drafts, never do.
A change shows on the site within that time at the latest, unless the CDN is purged, so choose a short one.

#### Cache tags

A response that is public in this way also carries the tags of what is in its body, in `Cache-Tag` (comma
separated, read by Cloudflare) and `Surrogate-Key` (space separated, read by Fastly), so a CDN can purge by tag
instead of by address:

| Tag                     | On                                                                           |
| ----------------------- | ---------------------------------------------------------------------------- |
| `collection:<slug>`     | every read of the collection                                                 |
| `list:<slug>`           | a list of the collection                                                     |
| `entry:<slug>:<id>`     | each entry in the body, and each related entry that `depth` filled in        |
| `brace`                 | every tagged response, to purge everything this CMS served                   |

`GET /api/redirects` without a token is tagged `redirects` and `brace`, and `GET /api/flags` `flags` and `brace`
(see [feature flags](flags.md)). A related entry is tagged only when the
reader sees it in the body: one behind a field the reader may not read, in a collection they may not read, in
another site or not published leaves no tag. A response with a token, a draft and a collection without `cache`
carry none. When the tags of a long list would pass 8000 bytes, the `entry:` tags are left out and the
`collection:` and `list:` ones stay.

For example, a CDN in front of the API stores `GET /api/posts/<id>?depth=1` with the tags `collection:posts`,
`entry:posts:<id>` and `entry:authors:<author id>`. Purging the tag `entry:authors:<author id>` (Cloudflare:
`POST /zones/<zone>/purge_cache` with `{"tags": ["entry:authors:<author id>"]}`; Fastly:
`POST /service/<service>/purge` with the header `Surrogate-Key: entry:authors:<author id>`) removes that response,
and every other one that showed the author, and nothing else. Purging `brace` removes everything.

#### Purging a CDN

`cache.purge` in the config says whom brace-cms asks to purge tags. It is not the same as a collection's
`cache`, which says how long a CDN may keep that collection's reads; `cache.purge` says whom to tell to drop them
early. One of:

```ts
export default defineConfig({
  // Cloudflare: the zone's id; a token with the Cache Purge permission in CLOUDFLARE_API_TOKEN
  cache: { purge: { provider: 'cloudflare', zoneId: '023e105f4ecef8ad9ca31a8372d0c353' } },
  // Fastly: the service's id; an API token with the purge_select scope in FASTLY_API_TOKEN
  // cache: { purge: { provider: 'fastly', serviceId: 'SU1Z0isxPaozGVKXdv0eY' } },
  // an address of your own, such as Varnish
  // cache: {
  //   purge: {
  //     provider: 'url',
  //     url: 'http://localhost:6081/purge',
  //     method: 'PURGE',
  //     headers: { authorization: 'Bearer {env:VARNISH_PURGE_TOKEN}' },
  //     body: '{"tags":{tagsJson}}',
  //   },
  // },
  // …
});
```

Tokens never go in the config, the database or the log: the config names an environment variable, `tokenEnv`
(default `CLOUDFLARE_API_TOKEN` or `FASTLY_API_TOKEN`), or `{env:NAME}` in a header of the `url` provider, and
it is read each time a purge is sent. The `url` provider's `method` is one of `POST` (the default), `PUT`,
`PATCH`, `DELETE`, `PURGE` and `BAN`; `body` may hold `{tags}` (the tags with commas between them) and
`{tagsJson}` (a JSON array of them), and is `{"tags":[…]}` without it; a header may hold `{tags}` too, with
spaces between them, as Varnish's xkey reads them (`headers: { 'xkey-purge': '{tags}' }`, `body: ''`);
`tagsPerRequest` (default 100, at most 1000) is how many tags one call carries, so lower it when your server
limits the length of a header. Its `url` must be `https`, or `http` on `localhost` or with
`webhooks.allowPrivate`; unlike a webhook it may be a private address, since you set it.

A purge is a delivery in the [webhooks](webhooks.md#cache-purges)' queue, with the event `cache.purge`: one per
call the CDN needs (Cloudflare takes 30 tags a call, Fastly 256), holding only its tags. It is sent at once,
retried when it fails, and kept in the delivery log like any other. A missing environment variable is a failed
try that names the variable, tried again later.

#### When brace-cms purges

With `cache.purge` set, brace-cms purges on its own whenever what a reader without a token sees changes:

| Change                                                                                  | Tags purged                                        |
| --------------------------------------------------------------------------------------- | -------------------------------------------------- |
| a publish (also on create or save with `?publish=1`, scheduled, in a release, in bulk)  | `entry:<slug>:<id>`, `list:<slug>`                 |
| an unpublish or a delete of a published entry (scheduled, in a release, in bulk too)    | `entry:<slug>:<id>`, `list:<slug>`                 |
| either of these, in a collection with a `path` or a `tree`                              | also `redirects`, as its addresses may have moved  |
| either of these, for each published entry that points to it by a relation, 3 levels up  | also `entry:<their slug>:<their id>`               |
| either of these, in the `feature-flags` collection                                      | also `flags`, for `GET /api/flags`                 |
| a published entry moved in an `orderable` collection                                    | `list:<slug>`                                      |
| a redirect added or removed                                                             | `redirects`                                        |
| the first start after `localization` or `sites` changed                                 | `brace`, everything                                |

A singleton's tag is `entry:<slug>:<slug>` (`entry:<slug>:<slug>:<site>` per site). Saving a draft, an
autosave, moving an entry to a workflow stage, restoring a version into the draft, changing or deleting an entry
that isn't published, and bringing one back from the trash (which brings it back as a draft) purge nothing.
When more than 500 published entries point to the changed one, their collections are purged instead
(`collection:<slug>` and `list:<slug>`). A bulk change and a release purge once, for all their entries.

A purge is queued once the change is saved, never as part of it: a CDN that is down or refuses never fails or
undoes a save; the purge is retried like any delivery, and one that can't even be queued is written to the
server's log. Without `cache.purge` nothing of this runs, and a change shows when the cached copy expires.

### Search

`search=words` lists the entries that have every word, anywhere in their text:

```
/api/posts?search=sqlite backup&limit=10
```

- It looks in `text`, `textarea` and `richText` fields, also inside groups, arrays and blocks. A field with
  a [read rule](access.md#field-rules) is never searched, for anyone.
- A word matches any part of a word (`base` finds "database"), ignoring case, accents and Arabic vowel
  marks. Words of one or two characters are ignored, and a search with nothing longer finds nothing.
- What is typed is only words: quotes, `AND` or `*` have no special meaning. At most 16 words count.
- The best matches come first, unless `sort` is given.
- It reads the published copy unless `draft=1`, and one site. With languages it searches the text of
  `locale`, with the default language's where that one has none, and every language for `locale=all`.
  With another `fallback`, what matches can differ a little from what is returned.
- `where`, `q`, `limit` and `page` apply too. Singletons ignore `search`.

The index is SQLite's FTS5 with trigrams, in the same database, so backups include it. It is a few times
the size of the text it holds. It is rebuilt when the server starts after the content model changes,
which can take a while on a large site. Rows written by other tools, such as the `sqlite3` shell, aren't
indexed until that happens.

### Access

| Request | Does |
|---|---|
| `GET /api/:collection/:id/access` | What the caller may do with the entry: `{ create, update, delete, publish, fields, stages }`, `stages` being the workflow stages it may move the entry to, with the role or key and the [access rules](access.md#access-rules) together. `fields` gives `{ read, update }` for every field. |
| `GET /api/:collection/access` | The same for a new entry (only `create` can be true), or for a singleton's entry once it exists. |

### Singletons

| Request | Does |
|---|---|
| `GET /api/:single` | The entry. `404` until it is saved, or until it is published without `draft=1`. |
| `PATCH /api/:single` | Creates the entry the first time (every required field needed), then changes it. |

A singleton's other paths below drop the `:id`: `/api/settings/publish`, `/api/settings/versions`
and so on.

### Languages

With `localization` in the config, fields marked `localized` hold a value per locale.

| Query | Reading | Writing |
|---|---|---|
| none | The default locale's value, as a plain value, so a site that doesn't know about languages keeps working. | A plain value is stored for the default locale. |
| `locale=bg` | Bulgarian's value, or `fallback`'s when it has none. | A plain value is stored for Bulgarian only; the other locales keep theirs. `null` clears it. |
| `locale=all` | Every locale: `title: { en: 'Hello', bg: 'Здравей' }`. | The body holds maps, merged locale by locale; `null` in a map clears that locale. |
| `fallback=en` | The locale to use where `locale` has no value. Default: the default locale. `fallback=none` turns it off, and the value is `null`. | |

An unknown `locale` or `fallback` is a `400` with an issue on that query. `depth` fills in related entries in
the same locale, and `q`, `search`, `sort` and `where` work on that locale's text. A value counts as empty when it is `null`, `''`,
an empty list or a rich text document without text. Access rules, webhooks and the audit log see the stored maps;
the audit log names changed fields as `title.bg`. Issues from a write are on `title.bg`, and `title.en` when the
default locale's value is missing.

`GET /api/locales` needs no token: `{ defaultLocale, locales: [{ code, dir }] }`, with `dir` `ltr` or `rtl`,
and `defaultLocale: null` when the config has no `localization`.

`GET /api/:collection/:id/translations` (`/api/:single/translations` for a singleton) is for people who can
edit: for each locale but the default, `{ status, fields }` with `ok`, `missing`, `outdated` or `review` (filled by
machine translation and not changed or approved since), per localized field.

```json
{ "bg": { "status": "outdated", "fields": { "title": "outdated", "slug": "ok" } } }
```

`POST` to the same path with `{ "locale": "bg" }`, and optionally `"fields": ["title"]`, says that the values are right as
they are: `review` and `outdated` become `ok`. It is for whoever may update the entry, and answers
`{ "approved": ["title"] }`. The text and the revision don't change. With `If-Match` it is refused with `412` when the
draft is another version than the one that was read.

`GET /api/:collection/translations` counts the entries of a collection by status, for people who can edit, and
`GET /api/:collection?draft=1&translation=bg:missing` lists those with that status. Fields with an `access.read` rule are
left out of both. `translation` is ignored without `draft=1`.

```json
{ "bg": { "missing": 12, "outdated": 3, "review": 5, "ok": 80 } }
```

With [`translation`](content-model.md#machine-translation) in the config,
`POST /api/:collection/:id/translate` (`/api/:single/translate`) translates localized text, for whoever may update the
entry:

| Body | Translates |
|---|---|
| `{ "from": "en", "to": "bg" }` | The values that are empty in `to`. |
| `{ …, "outdated": true }` | Also those that are out of date, replacing them. |
| `{ …, "fields": ["title"] }` | Exactly these, replacing what they have. |

It answers `{ "translated": ["title"] }`, with `warnings` (`[{ source, expected }]`) when a glossary term seems to be
missing, or `502` `translation_failed` with a `message` when the provider refuses. A value that someone changed in the
meantime is kept, and is not in `translated`.

Preview links (`POST …/preview?locale=bg`) call your `preview` function with the entry in that locale.

### Sites

With `sites` in the config, every request is for one site: `?site=shop`, else the request's host, else the first
site (see [sites](content-model.md#sites)). `GET /api/sites` lists them without a token:
`[{ "name": "shop", "label": null, "locales": ["en"], "domains": ["shop-cms.example.com"] }]`. Lists, reads and writes
of a per-site collection see that site's entries only, an id from another site is a `404`, and `GET /api/locales`
and `?locale=` follow the site's languages. `/api/auth/me` has the `sites` the user works in.

## Realtime

`GET /api/:collection/events` and `GET /api/:collection/:id/events` (`/api/:single/events` for a
singleton) are [server-sent events](https://developer.mozilla.org/docs/Web/API/Server-sent_events)
for changes. Each event's data is `{ collection, id, doc }`, and `doc` is `null` when there is
nothing to show.

| Reading | Events |
|---|---|
| published (the default) | `publish`, `unpublish`, and `delete` of an entry that was published |
| `draft=1` | `create`, `update`, `restore`, `publish`, `unpublish`, `stage`, `delete` |

The same rights, `locale` and site apply as to reading. The browser's `EventSource` can't send a
token, so it works for public collections; with a key, read the stream with `fetch`:

```js
const res = await fetch(`${cms}/api/posts/events?draft=1`, { headers: { authorization: `Bearer ${key}` } });
for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) console.log(chunk);
```

Nothing is replayed, so read again after reconnecting. A stream is closed after an hour.

## OpenAPI

`GET /api/openapi.json` is an OpenAPI 3.1 description of the entries API and the custom endpoints,
made from the config. It holds the collections the caller may read, so ask with the token the client
will use. Point Swagger UI at it, or make a client in another language:

```sh
curl -H "authorization: Bearer $KEY" https://cms.example.com/api/openapi.json > openapi.json
npx @openapitools/openapi-generator-cli generate -i openapi.json -g python -o client
```

## Publishing

| Request | Does |
|---|---|
| `POST /api/:collection/:id/publish` | Makes the draft the published version. |
| `POST /api/:collection/:id/unpublish` | Removes the published version; the draft stays. |
| `POST /api/:collection/:id/stage` | `{ stage }` moves the entry to another stage of its collection's [workflow](publishing.md#review-workflow). With a workflow, publishing is refused with `409 { error: 'stage', stage }` until the entry is at the publish stage. |
| `GET /api/:collection/:id/versions` | The history, newest first: `id`, `kind` (`save`, `publish`, `restore`, `autosave`), `author`, `createdAt`. |
| `GET /api/:collection/:id/versions/:version` | One version, with its `data`. |
| `POST /api/:collection/:id/versions/:version/restore` | Makes that version the draft. |
| `GET /api/:collection/:id/schedule` | The entry's pending publish and unpublish. |
| `POST /api/:collection/:id/schedule` | `{ action: 'publish' \| 'unpublish', at }`, with `at` an ISO time in the future. |
| `DELETE /api/:collection/:id/schedule/:schedule` | Cancels one. |
| `GET /api/schedules` | Everything pending, soonest first. For roles that can use releases. |
| `POST /api/:collection/:id/preview` | `{ url, token, expiresAt }`: a preview link for collections with a `preview` function. |

`PATCH …?autosave=1` saves like any `PATCH`, marks the version as an autosave, and never
publishes. These need a session whose role may publish, or a read-write key, except `/api/schedules`.

### Releases

For roles that may publish in every collection (admin, editor).

| Request | Does |
|---|---|
| `GET /api/releases` | The releases, with `itemCount`. |
| `POST /api/releases` | `{ name }` creates an open release. |
| `GET /api/releases/:id` | A release with its `items`, each with the entry's `title` and `status`. The `title` is the entry's id when the caller may not read the entry or its title field, and the `status` is `null` when it may not read the entry. |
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
| `GET /api/media` | A page of files, newest first (with `sites`: the current site's and the shared ones). `q` (name or alt text), `type` (`image/*` or an exact type), `ids` (comma-separated), `limit` (up to 100), `page`. [Private files](media.md#private-files) are listed only for those who may change media, who may ask for `private=1` or `private=0`. |
| `GET /api/media/:id` | One file's details. `404` for a private file, unless the caller may change media: then `url` is a signed link. |
| `POST /api/media` | Uploads `multipart/form-data` with a `file`, and optionally `alt`, `folder` and `private=1`. `413` over the size limit. With `sites`, the file belongs to the current site, or to all with `shared=1`. |
| `PATCH /api/media/:id` | Changes `alt`, `focalX` and `focalY` (0 to 1, or `null`), `folder`, `tags`, `private` (true or false), and with `sites` `shared: true` to share the file with all sites. |
| `DELETE /api/media/:id` | Deletes the file. `409` `{ error: 'referenced', total, docs }` while entries use it (drafts, published copies and the trash); `docs` lists the ones the caller may read. See [media](media.md). |
| `GET /uploads/:id/:filename` | The file. Takes `w`, `h`, `fit` and `format` for images; see [media](media.md#resized-images). A private file needs the `expires` and `sig` of a signed link (and `order`, for a [shop download](shop.md#digital-downloads)): `404` without them or once the link has expired, `410` `used_up` when an order's downloads are used up. |

Reading public files needs no token; the rest needs a role with `media` (admin, editor, author) or a read-write
key for every collection.

## AI assistance

With `ai` in the config, for signed-in users whose role is in `ai.roles` (not API keys). Each answer is a
suggestion; nothing is saved. See [AI assistance](ai.md).

| Request | Does |
|---|---|
| `POST /api/:collection/ai/seo` | `{ field, values, dropped }`: a title and description for the `seoFields()` group of a new entry or a singleton, from the posted form values. Needs `create` (or `update` on the singleton). |
| `POST /api/:collection/:id/ai/seo` | The same for an existing entry. Needs `update` on it. |
| `POST /api/:collection/ai/draft` | `{ prompt, values?, locale? }` gives `{ values, dropped }`: values for the empty fields of a new entry (or a singleton). Needs `create`. `404 no_ai_fields` when no field can be filled. |
| `POST /api/media/:id/ai/alt` | `{ locale? }` gives `{ alt }`: alt text for an image the site may see. Needs a role with `media`. `422 ai_image_unsupported` for SVGs and files that can't be sent. |
| `GET /api/configuration`, `PUT /api/configuration/ai` | Admins: the AI config and the default limits for everyone. |
| `PUT /api/users/:id/ai` | Admins: a user's own limits, or `{ off: true }`. |

Errors: `403 ai_off`, `429 ai_limit` with `Retry-After`, `502` (`ai_key`, `ai_busy`, `ai_failed`,
`ai_bad_answer`) and `504 ai_timeout`.

## Webhooks

Admins only. See [webhooks](webhooks.md).

| Request | Does |
|---|---|
| `GET /api/webhooks` | The webhooks, with their secrets. |
| `POST /api/webhooks` | `{ name, url, events, enabled? }` adds one, with a new secret. |
| `PATCH /api/webhooks/:id` | Changes `name`, `url`, `events` or `enabled`. |
| `DELETE /api/webhooks/:id` | Removes it and its deliveries. |
| `POST /api/webhooks/:id/test` | Sends a `ping`. |
| `GET /api/webhooks/:id/deliveries` | The newest 50 deliveries with their tries. |
| `POST /api/webhooks/deliveries/:delivery/resend` | Sends a delivery again. |

## Forms

See [forms](forms.md).

| Request | Does |
|---|---|
| `POST /api/forms/:slug` | Sends a form; anyone may. JSON or an HTML form post. |
| `GET /api/forms` | The forms with their fields and counts. Users who read submissions. |
| `GET /api/forms/:slug/submissions` | With `where`, `sort`, `page`, `limit`, or `format=csv`. |
| `GET` or `DELETE /api/forms/:slug/submissions/:id` | One submission. |

## Shop

With `shop` in the config. See [shop](shop.md#checkout).

| Request | Does |
|---|---|
| `POST /api/shop/checkout` | `{ items: [{ product, variant?, quantity }], email? }`: prices the lines from the published products, holds the stock and answers `201 { id, url }`, the Stripe Checkout page. Anyone who may read the products. |
| `POST /api/shop/orders/:id/refund` | `{ amount? }` (smallest unit; none: all that is left): refunds through Stripe and records it on the order. Admins only (role `admin`, and the orders collection's update rule). `200 { id, refund, state, refunded, revision, recorded }`; `409` for the wrong state or nothing left, `422 amount_too_large`, `502` when Stripe refuses. Honours `If-Match`. See [shop](shop.md#refunds). |
| `POST /api/shop/orders/:id/cancel` | Cancels a `paid` order and puts its stock back; refunds nothing. Admins only. `200 { id, state, revision, restocked, notes, refunded: false, refundable }`. See [shop](shop.md#cancelling-an-order). |
| `GET /api/shop/orders` | A signed-in visitor's own orders, newest first, in a short form (no email, address, payment or note), with links to the files each one gives when the shop sells [downloads](shop.md#digital-downloads). `?limit=` up to 50, `?after=` the `next` cursor. `401` without a token, `403` for users and keys. See [shop](shop.md#a-visitors-orders). |
| `POST /api/shop/stripe` | Stripe's webhook, for Stripe alone: the `Stripe-Signature` over the raw body must check out with the webhook secret, or it is `400`. Makes the order of a paid session, takes the stock, frees what an expired session held and records refunds; answers `200 { received: true }`. See [shop](shop.md#the-stripe-webhook). |

## Automations

See [automations](automations.md#api).

## Not overwriting each other

Reading a draft (`draft=1`) and writing an entry answer with `ETag`, the draft's revision in quotes,
such as `"7"`. Each write of the draft raises it: a save, an autosave, a translation, a restored version,
an entry back from the trash, an import and a field rename or removal. Publishing, unpublishing and moving it to another stage leave
it as it is. Send it as `If-Match` when you change, publish, unpublish, move, restore or delete the entry:
if the draft changed meanwhile, the answer is `412 { error: 'stale', updatedAt, revision }`, with the
current `ETag`, and nothing is written. Without `If-Match` a write goes through as before, unless the entry changed while the request's
own checks ran (access rules, hooks, validation): then the answer is `409 { error: 'conflict' }`, and
nothing is written either. A publish of an entry that was moved to another stage meanwhile is refused as
well (`409 { error: 'stage' }`). The `ETag` of a write is the revision that write made, even when another write came in
before the answer was sent. The `updatedAt` tags of 0.18 and before are not accepted any more (since 0.21.0): they answer `412`.

The admin also shows who has an entry open: `GET`, `POST` (take or keep, for two minutes;
`?takeover=1`) and `DELETE /api/:collection/:id/lock`, for users who may change it. A lock only
informs; it refuses no writes. The admin makes the entry read-only in the browser, which no other client does, so
`If-Match` is the only protection against two people overwriting each other.

## Comments

For signed-in users who may read the entry's drafts; API keys can't.

| Request | Does |
|---|---|
| `GET /api/:collection/:id/comments` | `{ comments, people }`; `people` are those a task can be given to. |
| `POST` on the same | `{ body, task?, assignee? }`, at most 5000 characters of plain text. |
| `PATCH /api/:collection/:id/comments/:comment` | `body` by its author; `assignee` by the author or who may change the entry; `done` by those and the assignee. |
| `DELETE` on the same | By its author or an admin. |

Comments stay while an entry is in the trash and go when it is removed for good. They are not part of
`brace-cms export`.

## Dashboard

`GET /api/dashboard`, for signed-in users: `{ recent, review, scheduled, tasks }` (`tasks`: your open tasks), up to 10 of each, from the
collections the role reads in this site. `review` holds unpublished work past the first stage of its
workflow.

## Custom endpoints

The config can add routes of its own under `/api`; see [hooks and endpoints](hooks.md#custom-endpoints).
`GET /api/modules`, for admins, lists the config's hooks and endpoints with each [module](hooks.md#modules-and-permissions)'s
permissions.

## Login and keys

| Request | Does |
|---|---|
| `GET /api/auth/status` | `{ setupRequired }`: whether the first admin is still to be made. |
| `POST /api/auth/setup` | `{ email, password }` makes the first admin and returns `{ token, user }`. Only while there are no users. |
| `POST /api/auth/login` | `{ email, password }` returns `{ token, user }`, or `{ twoFactor: true, ticket }` for a user with two-factor login. `429` with `Retry-After` after 5 failures. |
| `POST /api/auth/login/code` | `{ ticket, code }`, with a code from the app or a backup code, returns `{ token, user }`. The ticket lasts 5 minutes: `401` `login_expired` after that, `invalid_code` for a wrong code. |
| `GET /api/auth/two-factor` | `{ enabled, enabledAt, backupCodes, required, setup }` for the session's user; `backupCodes` is how many are left, `setup` an unfinished setup. |
| `POST /api/auth/two-factor/setup` | Starts a setup: `{ secret, uri, qr }` (`qr` is an SVG, or `null` for a very long email). `409` when it is on. |
| `POST /api/auth/two-factor/enable` | `{ code, password }` turns it on and returns `{ backupCodes }`, and ends the account's other sessions. A wrong password is a `401` `invalid_credentials` (counted toward the login limit, then `429`); an account without a password needs a session under 10 minutes old, else `403` `sign_in_again`. A wrong code is a `400` `invalid_code`. |
| `POST /api/auth/two-factor/backup-codes` | `{ code }` replaces the backup codes. |
| `POST /api/auth/two-factor/disable` | `{ code, password }` turns it off (`204`) and ends the account's other sessions. |
| `POST /api/auth/logout` | Ends the session in the header. |
| `GET /api/auth/me` | `{ user, permissions, twoFactor }`: the current user with their `role`, what the role may do, and `{ enabled, required }`. |
| `GET /api/auth/invite/:token` | `{ email, role, reset }` for an open invite or reset link; `404` once used, revoked or expired. |
| `POST /api/auth/invite/:token` | `{ password }` makes the invited user (`201`) or sets the new password and ends the user's other sessions (`200`). Returns `{ token, user }`; a reset for a user with two-factor login returns `{ twoFactor: true, ticket }` instead. |
| `GET /api/keys` | The API keys, without the keys themselves. Admins only. |
| `POST /api/keys` | `{ name, access: 'read' \| 'write', collections?, environment? }` returns the new key, once, in `key`. `environment: true` lets the key read the status of the environment, and nothing more (see [API keys](access.md#the-environment-option)); keys are listed with `environment` (`false` by default). Admins only. |
| `DELETE /api/keys/:id` | Revokes a key. Admins only. |

## Users

Admins only. See [access](access.md#users-and-roles).

| Request | Does |
|---|---|
| `GET /api/users` | `{ users, invites, roles, twoFactorRequired }`: the users (each with `twoFactor`), the open invite and reset links (without their tokens), the roles, and whether two-factor login is required. |
| `POST /api/users/invites` | `{ email, role }` returns the invite with its `token`, once. It replaces any open link for that email. |
| `DELETE /api/users/invites/:id` | Revokes an invite or reset link. |
| `PATCH /api/users/:id` | `{ role }` changes the user's role. `409` would leave no admin. |
| `POST /api/users/:id/reset` | A password reset link for the user, with its `token`, once. |
| `DELETE /api/users/:id` | Removes the user and ends their sessions; their entries stay. `409` would leave no admin. |
| `PUT /api/users/two-factor` | `{ required }` requires two-factor login of everyone. `409` `own_two_factor` until yours is on. While required, a session without it gets `403` `two_factor_setup` everywhere but `/api/auth`. |
| `DELETE /api/users/:id/two-factor` | Turns off another user's two-factor login. `409` for your own. |

## Audit log

Admins only. See [access](access.md#audit-log).

| Request | Does |
|---|---|
| `GET /api/audit` | `{ docs, total, page, limit }`, newest first: each row's `at`, `actor` (`{ type, name, id }`, `type` being `user`, `key`, `system` or `anonymous`), `action`, `collection`, `entryId`, `details`, `ip` and `userAgent`. |

It takes `collection`, `entry`, `actor` (a user's email, or `API key: <name>`), `action` (`entry.publish`,
or `entry` for every action on entries), `from` and `to` (ISO times), `limit` (up to 200; 50 by default) and
`page`.

## Purging the cache

For admins and roles with `cache: true`; users only, never API keys. `/api/configuration/*` is reserved for the
settings pages, so no collection may be called `configuration`. Needs `cache.purge` in the config for the
purge to do anything.

| Request | Does |
|---|---|
| `GET /api/configuration/cache` | `{ configured, provider, recent }`: whether `cache.purge` is set, its provider (`cloudflare`, `fastly`, `url` or `null`) and the last 50 purges with their tries, in the shape of `GET /api/webhooks/cache-purge/deliveries`. Tokens and header values are never in it. |
| `POST /api/configuration/cache/purge` | Body `{ collection? }`. Queues a purge of the tag `brace` (everything), or of `collection:<slug>` and `list:<slug>`. `202` with `{ queued }`, the number of tags; `404` for a collection that doesn't exist, `409` `cache_not_configured` without `cache.purge`. Written to the audit log as `cache.purge`. |

In the admin, the same two are **Configuration → Cache** (shown to admins and to roles with `cache: true`): whether
purging is set up and through whom, a **Purge everything** button that asks first, and the last purges with their
tags, status, tries and last error. The list of a collection that has `cache` has a **Purge cache** button for
that collection's tags, also asking first. Neither shows a purge button until `cache.purge` is set.

## Feature flags in the admin

Users who may read the `feature-flags` collection; never API keys, and nothing without a token. Only with `flags`
in the config.

| Request | Does |
|---|---|
| `GET /api/configuration/flags` | `{ flags, truncated }`: every flag, from the config and the entries, with its default, entry, effective value, last change, last read, `stale` and `looksSecret`. |
| `GET /api/configuration/flags/export` | The published flags as a `flags.json` download, `{ exportedAt, flags }`. Written to the audit log as `flags.export`. |

The fields, and what makes a flag stale, are in [feature flags](flags.md#the-admins-view-the-export-and-stale-flags).

## Environment status

Admins, and API keys made with `environment: true`, which open this route only. See
[deployment](deployment.md#environment-status-in-the-admin-and-over-the-api).

| Request | Does |
|---|---|
| `GET /api/configuration/environment` | `{ version, nodeEnv, variables, config, settings }`: the declared environment variables with `set`, `valid`, `problem` and, for non-secrets, `value`; the config values with `set`; and `settings.flags`, the flags the caller may read. Never a secret's value or length. `Cache-Control: private, no-store`. |

## Backups

Admins only. See [deployment](deployment.md#backups).

| Request | Does |
|---|---|
| `GET /api/backups` | The backups: `name`, `size`, `createdAt`. |
| `POST /api/backups` | Makes a backup, then deletes the oldest beyond `backups.keep` (14 by default). |
| `GET /api/backups/:name` | Downloads one. |
| `DELETE /api/backups/:name` | Deletes one. |
