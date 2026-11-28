# brace-cms

A small headless CMS in one process. You describe your content in a TypeScript file, and
brace-cms serves a REST API and an admin UI for it, with the data in a single SQLite file.

- **Content model in code:** collections with text, textarea, number, true/false, date, select
  and relation fields.
- **REST API:** list, read, create, update and delete, with paging, sorting, search and
  relations filled in on request.
- **Media library:** uploads with alt text and a focal point, picked from upload fields.
- **Drafts and publishing:** edits stay in a draft until they are published; websites see only
  the published version.
- **Admin UI:** lists, generated edit forms and validation, in English, Bulgarian and Arabic.
  It is written in [BraceML](https://github.com/pavlovt/braceml).
- **Login and API keys:** admin accounts with scrypt-hashed passwords and a first-run screen;
  read-only or read-write API keys for websites and scripts; collections that anyone can read.
- **SQLite:** Node's built-in `node:sqlite`, so there is nothing native to install. Backups
  from the admin or the command line, while the server runs.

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

## Backups

```sh
npx brace-cms backup              # data/backups/brace-<time>.db
npx brace-cms backup site.db      # or a file you name
```

The admin has the same under **Backups**, with downloads. A backup is a full copy of the
database made with SQLite's `VACUUM INTO`, so it is consistent even while the server is
writing. To restore one, stop brace-cms, delete `cms.db-wal` and `cms.db-shm` if they are
there, and copy the backup over `cms.db`.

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
| `slug` | a URL-safe name: lowercase letters, digits and single dashes | `from` (default: the `useAsTitle` field). Filled in from it when left empty; unique unless `unique: false`. Bulgarian is written in Latin letters; other scripts are kept. |
| `email` | an email address | |
| `url` | an `http:` or `https:` URL | |
| `json` | any JSON value | |
| `color` | `#rrggbb` | |
| `datetime` | an ISO 8601 time in UTC, like `2026-11-28T10:00:00.000Z` | Sent with any offset; the admin shows local time. |
| `richText` | a document tree; see [Rich text](#rich-text) | |
| `upload` | a media id, or a list with `many: true` | `many`, `mimeTypes` (like `['image/*']` or `['application/pdf']`). An image must have alt text before it can be used. |
| `group` | an object of its own `fields` | `fields` |
| `array` | a list of rows, each an object of its `fields` plus an `id` | `fields`, `minRows`, `maxRows`. `required` means at least one row. |
| `blocks` | a list of blocks, each `{ id, blockType, ...its fields }` | `blocks: [{ slug, label?, fields }]`, `minRows`, `maxRows`. See [Blocks](#blocks). |

Every field takes `label` and `required`, and these:

| Option | Does |
|---|---|
| `unique: true` | No two entries may have the same value. Kept by a SQLite index, so it also holds for two saves at once. Not for `boolean`, `json` and `many` relations. |
| `validate(value, doc)` | Your own check, run on the server after the built-in ones. Return `true` (or nothing) when the value is fine, or a message. May be `async`. |
| `condition` | When the field applies, judged on the fields next to it: `{ field: 'kind', equals: 'video' }`, `{ field: 'kind', in: ['video', 'audio'] }`, or `{ field: 'external' }` for "has a value". Otherwise the admin hides it and it isn't required; a value it already has is kept. |

Groups and arrays can hold any fields, groups and arrays included, except `slug` and `unique`
ones. Array rows get an `id` when they don't have one, so a site can key them. Error messages
name nested fields by path, such as `seo.title` or `links.0.url`, and a `PATCH` replaces a
group or array whole.

```ts
{ name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text' }, { name: 'description', type: 'textarea' }] },
{
	name: 'links',
	type: 'array',
	maxRows: 5,
	fields: [
		{ name: 'label', type: 'text', required: true },
		{ name: 'external', type: 'boolean' },
		{ name: 'url', type: 'url', required: true, condition: { field: 'external' } },
	],
},
```

`id`, `createdAt`, `updatedAt`, `publishedAt` and `status` are reserved names.

## Collections

| Option | Does |
|---|---|
| `slug` | The name in API paths: `/api/<slug>`. Lowercase letters, digits and `-`. `collections`, `auth`, `keys`, `login`, `setup`, `backups`, `media`, `uploads`, `webhooks`, `schedules` and `releases` are taken. |
| `labels` | `{ singular, plural }` for the admin. |
| `useAsTitle` | The field shown as the entry's title. |
| `access` | `{ read: 'public' }` lets anyone read the collection without a key. Writing always needs one. |
| `single` | `true` for a collection with exactly one entry, such as site settings or the footer. See [Singletons](#singletons). |
| `preview` | `(doc) => url`: the page that shows an entry on your site. Turns on preview links and live preview; see [Preview](#preview). |
| `fields` | See above. |

## Blocks

A `blocks` field is a page builder: an ordered list of blocks, each of one of the types you
define. Editors add blocks by type and reorder them by dragging or with the arrow buttons.

```ts
{
	name: 'content',
	type: 'blocks',
	blocks: [
		{ slug: 'hero', label: 'Hero', fields: [{ name: 'heading', type: 'text', required: true }, { name: 'image', type: 'upload' }] },
		{ slug: 'text', label: 'Text', fields: [{ name: 'body', type: 'richText', required: true }] },
		{ slug: 'divider', fields: [] },
	],
},
```

is stored, and returned by the API, as:

```json
[
  { "id": "k3v9x0a1", "blockType": "hero", "heading": "Welcome", "image": null },
  { "id": "p2m8c4d7", "blockType": "divider" }
]
```

A site renders a block by its `blockType`. Block fields can be any fields, blocks included,
except `slug` and `unique` ones; `blockType` is a reserved name in them. Errors name a block's
fields by position, such as `content.0.heading`.

## Rich text

A `richText` field is edited with a toolbar in the admin and stored as a document tree, in the
shape [Tiptap](https://tiptap.dev) and ProseMirror use, not as HTML:

```json
{ "type": "doc", "content": [
  { "type": "heading", "attrs": { "level": 2 }, "content": [{ "type": "text", "text": "Who we are" }] },
  { "type": "paragraph", "content": [
    { "type": "text", "text": "We build " },
    { "type": "text", "text": "small", "marks": [{ "type": "link", "attrs": { "href": "/about" } }, { "type": "bold" }] }
  ] }
] }
```

It may hold paragraphs, headings 2 to 4, bulleted and numbered lists, quotes, code blocks,
dividing lines and line breaks, with bold, italic, underline, strikethrough, code and links. The
API refuses anything else, and links that don't go to `http(s):`, `mailto:`, `tel:` or a path;
other attributes are dropped.

To show it on a site, `brace-cms` exports two helpers that work in the browser too:

```ts
import { renderRichText, richTextToText } from 'brace-cms';

renderRichText(post.body); // '<h2>Who we are</h2><p>We build <a href="/about"><strong>small</strong></a></p>'
richTextToText(post.body); // 'Who we are\nWe build small', for excerpts and search
```

`renderRichText` escapes all text and writes only the elements above, so its output is safe to
insert into a page.

## Webhooks

Webhooks tell another service when content changes, for example to rebuild a static site. Add
them in the admin under **Webhooks**: a URL and the events to send.

| Event | When |
|---|---|
| `entry.publish` | An entry is published, also with `?publish=1` |
| `entry.unpublish` | An entry is unpublished |
| `entry.delete` | An entry is deleted |
| `release.publish` | A release is published; the body has `release` and its `items`. Each entry in it also sends its own `entry.publish` or `entry.unpublish`. |
| `ping` | **Send a test** in the admin |

Each call is a `POST` with a JSON body:

```json
{ "event": "entry.publish", "collection": "posts", "id": "…", "entry": { "title": "…" }, "occurredAt": "2026-11-28T18:22:24.000Z" }
```

`entry` is the published entry for `entry.publish`, and `null` otherwise. The headers say which
event it is (`X-Brace-Event`), which delivery (`X-Brace-Delivery`), and sign the body:
`X-Brace-Signature: sha256=<HMAC-SHA256 of the raw body with the webhook's secret>`. Check it
before trusting the call:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
const ok = signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

A call that doesn't get a `2xx` answer within 10 seconds is tried again after 1 minute, 5 minutes,
30 minutes and 2 hours, then marked failed. The admin shows every delivery with its tries, and
can send one again. Calls are made by the brace-cms process; ones still waiting when it stops
are sent when it starts again.

| Request | Does |
|---|---|
| `GET /api/webhooks` | The webhooks, with their secrets. Session only, like everything here. |
| `POST /api/webhooks` | `{ name, url, events, enabled? }` adds one; a secret is made for it. |
| `PATCH /api/webhooks/:id`, `DELETE /api/webhooks/:id` | Changes or removes one. |
| `POST /api/webhooks/:id/test` | Sends a `ping`. |
| `GET /api/webhooks/:id/deliveries` | The newest 50 deliveries with their tries. |
| `POST /api/webhooks/deliveries/:delivery/resend` | Sends a delivery again. |

## Media

Files uploaded in the admin's **Media** page, or through the API, are stored in `uploads/` next
to the database, one folder per file, and listed in the database with their type, size, image
size, alt text and focal point. Upload fields store media ids; `depth=1` replaces them with:

```json
{ "id": "…", "filename": "sea.jpg", "mimeType": "image/jpeg", "size": 248113, "width": 1200, "height": 800,
  "alt": "The sea at sunset", "focalX": 0.75, "focalY": 0.3, "url": "/uploads/…/sea.jpg", "createdAt": "…" }
```

- **Anyone can read files and their details.** The ids are random, and websites need images
  without a key. Uploading, changing and deleting need a session, or a read-write key that may
  use the collection name `media`.
- **The bytes decide what a file is.** PNG, JPEG, GIF, WebP and SVG are recognised from their
  content, whatever their name; a file that claims to be an image and isn't is refused.
- **Files are served safely.** Images, video and audio are shown in the browser, under a
  `sandbox` Content-Security-Policy, so an SVG can't run scripts on your domain. Everything else
  is sent as a download, and all files get `X-Content-Type-Options: nosniff`.
- **Size limit:** 20 MB by default; set `media: { maxSize }` (bytes) in the config.
- **Alt text is checked where it matters:** an image without it can be uploaded, but not used in
  an entry until it has some.
- Deleting a file doesn't change the entries that use it; `depth=1` then gives `null` for it.

| Request | Does |
|---|---|
| `GET /api/media` | A page of files, newest first. `q` (name or alt text), `type` (`image/*` or an exact type), `ids` (comma-separated), `limit` (max 100), `page`. |
| `GET /api/media/:id` | One file's details. |
| `POST /api/media` | Uploads `multipart/form-data` with a `file` and optionally `alt`. |
| `PATCH /api/media/:id` | Changes `alt`, `focalX` and `focalY` (0 to 1, or null). |
| `DELETE /api/media/:id` | Deletes the file. |
| `GET /uploads/:id/:filename` | The file itself, or a resized copy of an image; see below. |

To restore uploads with a database backup, copy the `uploads` folder too; `brace-cms backup`
copies only the database.

### Resized images

Install [sharp](https://sharp.pixelplumbing.com) next to brace-cms to get resized copies of JPEG,
PNG, WebP and AVIF images:

```sh
npm install sharp
```

```html
<img src="/uploads/…/sea.jpg?w=800&format=webp" alt="…">
<img src="/uploads/…/sea.jpg?w=400&h=400" alt="…">  <!-- a square, cropped around the focal point -->
```

| Query | Does |
|---|---|
| `w`, `h` | Width and height, 1 to 4000 pixels. With only one, the image keeps its shape. Images are never made larger. |
| `fit` | With both sizes: `cover` (the default) fills the box and crops around the focal point; `inside` fits the whole image in the box. |
| `format` | `webp`, `avif`, `jpeg` or `png`. |

Each copy is made once and kept in the file's `variants` folder, up to 30 per file; others are
made each time they are asked for. Without sharp, the original is sent and brace-cms says once
that sharp is missing. SVG and GIF are always sent as they are.

## Singletons

A collection with `single: true` has one entry and no list. The API uses the collection's path
for it, without an id, and the admin opens it straight in the editor:

| Request | Does |
|---|---|
| `GET /api/settings` | The entry, published or with `draft=1`. `404` until it is saved (or published). |
| `PATCH /api/settings` | Creates the entry the first time (every required field needed), then changes it. Takes `?publish=1`. |
| `POST /api/settings/publish`, `/unpublish` | As for other entries. |

Relations can't point to a singleton.

## API keys

Create keys in the admin, under **API keys**. A key is shown once, when it is created; only a
hash is stored. Each key is read-only or read-write, and can be limited to some collections.
Send it like a session token:

```sh
curl -H "Authorization: Bearer bk_..." http://localhost:4000/api/posts
```

A key can't create or revoke keys; only someone logged in to the admin can.

## Drafts and publishing

Every entry has a draft, which is what you save, and a published version, which is what the API
returns by default. Saving changes only the draft. **Publish** copies the draft to the published
version; **Unpublish** removes the published version, so the entry disappears from the API.

Add `?draft=1` to a read to get drafts instead. Drafts can be read only with a session or a
read-write key, so a read-only key is safe to put in a website. In the draft view every entry has
a `status`:

| `status` | Means |
|---|---|
| `draft` | Never published, or unpublished. |
| `published` | Published, with no changes since. |
| `changed` | Published, and the draft has changed since. |

Entries saved before 0.1.3, when brace-cms had no drafts, count as published.

### Preview

Give a collection a `preview` function that returns the URL of an entry's page on your site:

```ts
{ slug: 'posts', preview: (doc) => `https://example.com/blog/${doc.slug}`, fields: [/* … */] }
```

The editor then has two buttons:

- **Preview** opens that page with `?preview=bp_…` added. The token in it can read drafts of
  any collection for an hour, and nothing else: no writing, no history, no keys. Your site reads
  it with `previewToken()` and sends it with `?draft=1` while it is there.
- **Live preview** shows the page next to the form and sends it the entry on every change,
  before it is saved. On the site, `onPreview` receives it; messages from any origin but the
  admin's are ignored.

```ts
import { onPreview, previewToken } from 'brace-cms';

const token = previewToken(); // from ?preview=, or null
const post = await fetch(`${api}/api/posts/${id}?draft=1`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
onPreview('https://cms.example.com', ({ doc }) => render(doc));
```

In live preview, relations and uploads arrive as ids, as the editor holds them. The site's page
must allow being framed by the admin (no `X-Frame-Options: DENY`, or a `frame-ancestors` that
names it). The API sends no CORS headers, so read drafts from your site's server, not from the
browser on another origin.

| Request | Does |
|---|---|
| `POST /api/:collection/:id/preview` | `{ url, token, expiresAt }` for the entry, for writers. A singleton's is `/api/<slug>/preview`. |

### Scheduling

An entry can be set to publish or unpublish at a time, from the **Schedule** box in the editor or
the API. Each entry has at most one pending publish and one pending unpublish; setting a new time
replaces the old one. The brace-cms process does the work on time; if it was stopped at that
moment, it does it when it starts. A scheduled publish publishes the draft as it is then, calls
webhooks, and appears in the history as "Scheduled by" whoever set it.

| Request | Does |
|---|---|
| `GET /api/:collection/:id/schedule` | The entry's pending times. |
| `POST /api/:collection/:id/schedule` | `{ action: 'publish' \| 'unpublish', at }`, with `at` an ISO time in the future. |
| `DELETE /api/:collection/:id/schedule/:schedule` | Cancels one. |
| `GET /api/schedules` | Everything pending, soonest first. Session only. |

These need a session or a read-write key, like drafts. A singleton's are at `/api/<slug>/schedule`.

### Releases

A release groups changes to several entries, each a publish or an unpublish, so they go live
together. Create one under **Releases** in the admin, then add entries to it from their editors.
Publishing a release, now or at a time you set, runs all its changes in one SQLite transaction,
publishing each draft as it is at that moment; an entry deleted since it was added is skipped.
A published release is kept, read-only, as a record.

| Request | Does |
|---|---|
| `GET /api/releases`, `POST /api/releases` | Lists releases, or creates one from `{ name }`. |
| `GET /api/releases/:id` | A release with its items and each entry's title and status. |
| `PATCH /api/releases/:id`, `DELETE /api/releases/:id` | Renames or deletes an open release. |
| `POST /api/releases/:id/items` | `{ collection, id, action }` adds an entry, or changes its action. |
| `DELETE /api/releases/:id/items/:collection/:entry` | Removes an entry. |
| `POST /api/releases/:id/publish` | Publishes it now. |
| `POST /api/releases/:id/schedule`, `DELETE …/schedule` | Sets `{ at }` or removes the time. |
| `GET /api/:collection/:id/releases` | The open releases an entry is in. |

Releases are for people logged in to the admin; API keys can't use them.

### History

Every save, publish and restore keeps a copy of the entry, with who made it: a user's email or
`API key: <name>`. The editor's **History** panel lists them and shows, word by word, what
restoring one would change. Restoring makes the old copy the draft again, if it still fits the
content model; it doesn't publish it.

The newest 100 versions of each entry are kept; set `versions: { max }` in the config to keep
more or fewer. Deleting an entry deletes its history.

The editor also saves the draft by itself two seconds after you stop typing, for entries that
already exist. An autosave is checked like any save, so a draft with a missing required field
isn't saved until it's fixed; the editor says so next to the buttons. Autosaves never publish.
Through the API it is `PATCH …?autosave=1`: its version is marked `autosave`, and autosaves by the
same person less than 10 minutes apart share one version, so the history stays readable.

| Request | Does |
|---|---|
| `GET /api/:collection/:id/versions` | The versions, newest first: `id`, `kind` (`save`, `publish`, `restore`, `autosave`), `author`, `createdAt`. |
| `GET /api/:collection/:id/versions/:version` | One version, with its `data`. |
| `POST /api/:collection/:id/versions/:version/restore` | Makes that version the draft. |

History needs the same rights as drafts: a session or a read-write key. A singleton's history is
at `/api/<slug>/versions`.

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
| `GET /api/backups` | The backups: `name`, `size`, `createdAt`. Session only. |
| `POST /api/backups` | Makes a backup. Session only. |
| `GET /api/backups/:name` | Downloads a backup. Session only. |
| `GET /api/collections` | The content model: the collections the caller may read. |
| `GET /api/:collection` | A page of published entries. `limit` (max 100), `page`, `sort=name` or `sort=-name` (also `createdAt`, `updatedAt`, `publishedAt`), `q` (searches the title field), `depth=1` (fills in relations the caller may read; others stay ids), `draft=1` (drafts instead). |
| `GET /api/:collection/:id` | One published entry. Takes `depth=1` and `draft=1`. |
| `POST /api/:collection` | Creates an entry as a draft. `?publish=1` publishes it too. |
| `PATCH /api/:collection/:id` | Changes the fields sent, in the draft. `null` clears an optional field. `?publish=1` publishes the result. |
| `POST /api/:collection/:id/publish` | Makes the draft the published version. |
| `POST /api/:collection/:id/unpublish` | Removes the published version; the draft stays. |
| `DELETE /api/:collection/:id` | Deletes the entry, draft and published version. |

Published entries have `publishedAt`; their `updatedAt` is when the published version last changed.

Invalid input returns `400` with `{ "error": "invalid", "issues": { "field": ["message"] } }`.

Next on the roadmap: media, rich text and blocks (0.3).
