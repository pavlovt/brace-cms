# The content model

Your content is described in `cms.config.ts`, in TypeScript. brace-cms checks it when it starts
and stops with a clear message if something is wrong, such as a relation to a collection that
doesn't exist.

Entries are stored as JSON, so adding a collection or a field needs no migration: restart, and
it's there.

You can also build collections in the admin on your own computer, saved as JSON that the config
imports; see [the content-type builder](builder.md).

## Collections

```ts
import { defineConfig } from '@brace-cms/cms';

export default defineConfig({
	collections: [
		{ slug: 'posts', labels: { singular: 'Post', plural: 'Posts' }, useAsTitle: 'title', fields: [/* … */] },
	],
});
```

| Option | Does |
|---|---|
| `slug` | The name in API paths: `/api/<slug>`. Lowercase letters, digits and `-`. `collections`, `auth`, `keys`, `login`, `setup`, `backups`, `media`, `uploads`, `webhooks`, `schedules`, `releases`, `redirects`, `trash`, `views`, `mcp` and `builder` are among those taken. |
| `labels` | `{ singular, plural }` for the admin. |
| `useAsTitle` | The field shown as the entry's title in lists and pickers. |
| `access` | `{ read: 'public' }` lets anyone read the collection's published entries without a key. Writing always needs one. See [access](access.md). |
| `single` | `true` for a collection with exactly one entry. See [singletons](#singletons). |
| `preview` | `(doc) => url`: the page that shows an entry on your site, for preview links and live preview. See [publishing](publishing.md#preview). |
| `hooks` | Server code run when entries change; see [hooks](hooks.md). |
| `fields` | The fields, below. |

The config also takes `media: { maxSize }` (see [media](media.md)), `versions: { max }`
(see [publishing](publishing.md#history)), `roles`, `audit: { days }`, `backups: { keep }` (see [deployment](deployment.md#backups)), `cors` (see [deployment](deployment.md#calling-the-api-from-other-sites)) and `endpoints` and `modules` (see [hooks](hooks.md#custom-endpoints)), `trustProxy` (see
[access](access.md)), `webhooks: { allowPrivate }` (see [webhooks](webhooks.md#private-addresses)), and a collection's `workflow` (see [publishing](publishing.md#review-workflow)).

`flags` lists feature flags: `[{ key: 'newCheckout', type: 'boolean', value: false }]`, with a `type` of `boolean`,
`string`, `number` or `json`, a default `value` of that type, and optionally `description`, `public` and `production`.
Keys are letters, digits and `_`, starting with a letter; at most 500 flags. Listing them, even as `[]`, adds a
`feature-flags` collection where editors set them, so a collection of your own can't be called `feature-flags` or
`flags`. Keep secrets out of flags: they are meant to be read by your site. The guide for reading them comes with
the API.

## Fields

| Type | Stored as | Options |
|---|---|---|
| `text` | a string | `maxLength` |
| `textarea` | a string | |
| `richText` | a document tree; see [rich text](#rich-text) | |
| `number` | a number | `min`, `max` |
| `boolean` | `true` or `false` | |
| `money` | `{ amount, currency }`: a whole number of the currency's smallest unit and its code, like `{ amount: 1250, currency: 'EUR' }`; see [money](#money) | `currency`, `min`, `max` |
| `date` | `YYYY-MM-DD` | |
| `datetime` | an ISO 8601 time in UTC, like `2026-11-28T10:00:00.000Z` | Sent with any offset; the admin shows local time. |
| `select` | one of the option values | `options: [{ value, label? }]` |
| `slug` | a URL-safe name: lowercase letters, digits and single dashes | `from`; see [slugs](#slugs). |
| `email` | an email address | |
| `url` | an `http:` or `https:` URL | |
| `color` | `#rrggbb` | |
| `json` | any JSON value | |
| `relation` | an entry id, or a list with `many: true` | `to: '<collection slug>'`, `many` |
| `upload` | a media id, or a list with `many: true` | `many`, `mimeTypes` (like `['image/*']`), `private` (private files only). See [media](media.md). |
| `group` | an object of its own fields | `fields` |
| `array` | a list of rows, each an object of its fields plus an `id` | `fields`, `minRows`, `maxRows` |
| `blocks` | a list of typed blocks | `blocks`, `minRows`, `maxRows`; see [blocks](#blocks). |

Every field takes these:

| Option | Does |
|---|---|
| `name` | The key in the stored entry. Letters, digits and `_`. `id`, `createdAt`, `updatedAt`, `publishedAt` and `status` are taken. |
| `label` | Shown in the admin. Defaults to the name as words: `publishedOn` → "Published on". |
| `required` | The entry can't be saved without it. For an array or blocks: at least one row. For a `many` relation or upload: at least one item. |
| `index` | An index on the value, so filtering with `where` and sorting on this field stay fast with many entries. For `text`, `number`, `date`, `datetime`, `select`, `boolean`, `email`, `url`, `slug`, and single `relation` or `upload` fields at the top level, not localized ones. Costs a little on every write, so use it on the fields you filter or sort by. |
| `unique` | No two entries may have the same value. Kept by a SQLite index, so it holds even for two saves at once. Not for `boolean`, `json`, nested fields, and `many` relations or uploads. |
| `validate(value, doc)` | Your own check, run on the server after the built-in ones, with the whole entry. Return `true` (or nothing) when the value is fine, or a message. May be `async`. It isn't run for a field whose `condition` doesn't apply, nor for what is inside such a group, array or blocks field; for a localized group, array or blocks field it runs on the fields inside each locale's value. |
| `condition` | When the field applies; see [conditions](#conditions). |
| `localized` | One value per language; see [localisation](#localisation). |

```ts
{
	name: 'ends',
	type: 'datetime',
	validate: (value, doc) => (value == null || value > doc.starts ? true : 'Must be after the start'),
},
```

Every built-in message has a code and parameters next to its English text (`detailsOf(issues)` in `@brace-cms/schema`, and
`details` in the API's `invalid` answer, see [the API](api.md#conventions)), so the admin can show it in the user's
language. Your own `validate` message is shown as you wrote it.

### Slugs

A `slug` field is made from another field, `from`, or the collection's `useAsTitle`: "Hello,
World!" becomes `hello-world`. It is filled in on save when it is empty, and gets `-2`, `-3`… when
the name is taken; the editor shows what it will be as a placeholder. A slug that is set never
changes by itself when the title changes, so links keep working; clear it to make a new one.
Slugs are unique unless `unique: false`. Bulgarian is written in Latin letters (Здравей →
`zdravey`); other scripts, such as Arabic, are kept.

### Renaming a field

Give the field its new name and say what it was: `{ name: 'heading', renamedFrom: 'title', type: 'text' }`.
The server then won't start until `npx brace-cms rename` has moved the stored values, in drafts,
published copies and history. It shows how many there are and asks first (`--yes` doesn't). Back up
before. Once moved, `renamedFrom` can be removed. Top-level fields only.

## Money

`{ name: 'price', type: 'money' }` stores an amount and its currency, never a decimal:

```json
{ "price": { "amount": 1250, "currency": "EUR" } }
```

`amount` is a whole number (a safe integer) of the currency's smallest unit, such as cents, so 1250 euro cents is 12.50 EUR
and 1500 yen is ¥1,500. `currency` is an ISO 4217 code of three capital letters. Only the shape of the code is checked,
not a list of currencies, so that a value one server accepts is accepted by another. A decimal, a string or `NaN` for the
amount is refused, and so is any other key. How many digits a currency has after the point (JPY 0, USD 2, KWD 3) comes
from the runtime's Intl data (CLDR), which can differ from ISO 4217 for a few currencies, such as ISK.

| Option | Does |
|---|---|
| `currency` | One currency only, such as `'EUR'`. The stored currency must be it, and the admin asks for the amount only. Without it, each value has its own, picked in the admin. |
| `min`, `max` | The lowest and highest amount, in the smallest unit: `min: 0` for no negative prices. Whole numbers. |

A money field can't be `localized` (a price per language is not supported), `unique` or `index`ed, or be in a [form](forms.md),
and it isn't searched. The AI help never sends it to the model, nor drafts it. Versions, webhooks, export and import
carry it as the JSON above.

In the API, filter and sort on its two parts: `where[price.amount][gte]=1000` (a whole number), `where[price.currency][eq]=EUR`
(any case), `sort=price.amount`; `sort=price` is the same as `price.amount`. This works for top-level fields without a read
rule, like other filters. Sorting mixes currencies if the field has several, so filter by currency first.

`@brace-cms/schema` has the helpers, for the admin and for your site:

```ts
import { formatMoney, parseMoneyInput, formatMoneyInput, currencyDigits, isMoney } from '@brace-cms/schema';

formatMoney({ amount: 1250, currency: 'EUR' }, 'bg');   // '12,50 €'  (the locale defaults to 'en')
formatMoney({ amount: 1500, currency: 'JPY' });         // '¥1,500'
parseMoneyInput('12,50', 'EUR', 'bg');                  // 1250: no float arithmetic, and never rounded
parseMoneyInput('12.345', 'EUR');                       // null: more decimals than the currency has
formatMoneyInput(1250, 'EUR');                          // '12.50', to put in an input
currencyDigits('KWD');                                  // 3
```

`parseMoneyInput` reads the digits, decimal separator and thousands separator of the locale (a `.` also where the locale's is
`,`), and Arabic digits; it returns `null` for text that isn't an amount, such as `12,50` in English, where a comma is a
thousands separator that must be followed by three digits.

## Tags

`{ name: 'tags', type: 'tags', type: 'tags' }` is a list of short strings, trimmed and without repeats, with
`maxTags` and `maxLength` (100) if you like. The admin suggests values already used, which
`GET /api/:collection/tags/:field?q=` lists for those who may read drafts. Filter with `contains`,
`in`, `nin` and `exists`; full-text search finds them. When tags need pages of their own, use a
`relation` to a tags collection.

## Manual order

`orderable: true` on a collection gives its entries an order set by hand: drag them in the admin's
list, or use the arrow keys on the handle. Lists come back in that order unless you ask for another
`sort`. To move one from code, `POST /api/:collection/:id/move` with `{ "after": id }`,
`{ "after": null }` (the start) or `{ "before": id }`; it takes the right to update. The order is not
part of the draft, so it applies to the published list at once, and it sends no webhook.

## Trees

`tree: true` adds a `parent` relation to the same collection, for nested pages, navigation and
categories. The collection needs a slug field, and each entry gets a `path` made of its parents'
slugs and its own, such as `/about/team`. It is `null` while a parent isn't published (in the
published view) or has no slug. An entry can't be inside itself. Combine with `orderable: true` to
order siblings; the admin then shows the tree with indentation.

```ts
{ slug: 'pages', tree: true, orderable: true, useAsTitle: 'title', fields: [{ name: 'title', type: 'text' }, { name: 'slug', type: 'slug' }] }
```

Children of a deleted entry keep an id that points nowhere, so the delete asks first.

## Redirects

Give a collection the path its entries have on your site, and brace-cms keeps the old one whenever a
published path changes:

```ts
{ slug: 'posts', path: (doc) => '/blog/' + doc.slug, fields: [...] }
```

Trees have a path without this (a `path` function there gets it as `doc.path`). The function also
gets `{ site, locale }`. `GET /api/redirects` lists the redirects as
`{ from, to, status, locale, auto }`; brace-cms doesn't serve your site, so apply them there: match a request on its path, a `from` without a query for any query and
a `from` with one for that query alone. So a redirect back to its own path with only `#…` or `?…` added is a circle. Anyone
may read them, but one to an entry shows only to those who may read that collection, and only while
the entry is published. Add your own (301 or 302, circles refused) in the admin or with
`POST /api/redirects` `{ from, to, status, locale }`, and remove them with `DELETE /api/redirects/:id`;
both take the right to publish everything. With sites, `?site=` names the site. Redirects are not part
of `brace-cms export`.

## Trash

Deleting an entry moves it to the trash, out of every read, list and search, and frees its unique
values. It stays 30 days (`trash: { days: 90 }` to change that) and can be restored from the admin's
Trash page or with `POST /api/trash/:collection/:id/restore`. A restored entry keeps its history and
comes back as a draft, so publish it again; if another entry has taken a unique value meanwhile, the
restore says which. Restoring takes the right to delete the entry. Admins can remove entries for good
(`DELETE /api/trash/:collection/:id`, or `DELETE /api/trash` for everything), and `GET /api/trash`
lists what is there. Webhooks and the audit log see the move to the trash as a delete; restoring
runs no hooks and sends no webhook. `brace-cms export` leaves the trash out.

## Bulk actions and saved views

Tick entries in a list to publish, unpublish, move to the trash, move to a review stage, set one
field, or [translate them and mark translations as reviewed](#reviewing-translations). From code: `POST /api/:collection/bulk` with up to 100 `ids`, an `action` (`publish`,
`unpublish`, `trash`, `stage` with `stage`, `set` with `data`, `translate` with `locale` and optionally
`outdated: true`, `approve` with `locale`) and the answer is
`{ results: [{ id, ok, status, error?, issues? }] }`. Each entry is handled as its own request, so it
is checked against the access rules and gets its own version, webhooks and audit line; one that is
refused doesn't stop the others, and an entry others point to is not trashed this way.

Lists let you choose columns, and the current search, filters, sorting and columns can be saved as a
view: your own, or shared by an admin. `GET /api/views?collection=`, `POST /api/views`
`{ collection, name, query, columns, shared }` and `DELETE /api/views/:id` are for signed-in users.

## MCP server

AI assistants that speak the Model Context Protocol can read and edit content at `/api/mcp`, with an API key.
The tools, the key's limits and the other helpers for assistants are in [Working with AI assistants](mcp.md).

## Import from WordPress

In WordPress, export all content (Tools, Export), then write a mapping file that names, for each part
you want, a collection of yours and which of its fields gets which value:

```json
{
  "authors": { "collection": "authors", "fields": { "name": "name" } },
  "categories": { "collection": "categories", "fields": { "name": "title", "slug": "slug", "parent": "parent" } },
  "posts": {
    "collection": "posts",
    "fields": { "title": "title", "slug": "slug", "content": "body", "excerpt": "summary", "author": "author",
      "categories": "categories", "tags": "tags", "image": "cover" }
  }
}
```

```sh
brace-cms import export.xml --from wordpress --map map.json --dry-run
brace-cms import export.xml --from wordpress --map map.json
```

The parts are `posts`, `pages`, `categories`, `tags` and `authors`; a value you don't map is left
out. `image` is the featured image. `author`, `categories` and `tags` go into a relation (map that
part too) or into a text or `tags` field as names. Published posts come in published with their date;
other statuses become drafts. Images are downloaded into the media library, and HTML becomes rich
text. Rich text has no images, so those inside a post are only added to the library; shortcodes stay
as text. The command lists everything it couldn't keep, and writes nothing if any entry doesn't fit
your content model (`--dry-run` writes nothing either way). Entries get ids from their WordPress ids,
so running it again updates them, replacing edits made since.

## SEO fields

`seoFields()` from `@brace-cms/cms` is a ready-made group named `seo`: `title`, `description`, `image`,
`canonical` and `noindex`. The admin shows length hints and how a search result may look; nothing is
enforced. It is a plain group, so name it with `seoFields({ name: 'social' })` or change its `fields`.

```ts
fields: [{ name: 'title', type: 'text' }, seoFields()]
```

## Embeds

`{ name: 'video', type: 'embed' }` takes a YouTube, Vimeo, Bluesky or Mastodon link. On save the API
asks the provider (oEmbed) and stores `{ url, provider, title, html }` with `author`, `thumbnail`,
`width` and `height` when given, so your site renders it without calling out. Only these providers
are called; list your Mastodon servers in `embeds: { mastodon: ['mastodon.social'] }` (the default).
A server at a private address is refused unless [`webhooks.allowPrivate`](webhooks.md#private-addresses).
Rich text takes embeds too. `renderRichText` writes them as links, or with `{ embeds: true }` as an
`<iframe>` of the provider's player that brace-cms builds from the link, on the provider's own host,
sandboxed and lazy-loaded; the stored `html` is never written. A Bluesky post whose stored code has
no account id stays a link, and so does a Mastodon post unless you pass its server: `{ embeds: true, mastodon: ['mastodon.social'] }`. For an `embed` field, `embedFrame(embed, { mastodon })` gives the same `<iframe>` (or
`null`); don't insert `html` into a page yourself.
A link that stays the same is not looked up again. `brace-cms import` takes stored embeds as they are.

## Groups and arrays

A `group` keeps fields together as one object; an `array` is a list of rows with the same
fields. Both can hold any fields, groups and arrays included, except slugs and unique fields.

```ts
{ name: 'seo', label: 'SEO', type: 'group', fields: [{ name: 'title', type: 'text' }, { name: 'description', type: 'textarea' }] },
{
	name: 'links',
	type: 'array',
	maxRows: 5,
	fields: [
		{ name: 'label', type: 'text', required: true },
		{ name: 'url', type: 'url', required: true },
	],
},
```

```json
{ "seo": { "title": "…", "description": null }, "links": [{ "id": "k3v9x0a1", "label": "Docs", "url": "https://…" }] }
```

Rows get an `id` when they don't have one, so a site can key them. Errors name nested fields by
path, such as `seo.title` or `links.0.url`. A `PATCH` that sends a group or array replaces it
whole. In the admin, rows can be added, removed and reordered by dragging or with the arrows.

## Blocks

A `blocks` field is a page builder: an ordered list of blocks, each of a type you define with
its own fields.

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

```json
[
  { "id": "k3v9x0a1", "blockType": "hero", "heading": "Welcome", "image": null },
  { "id": "p2m8c4d7", "blockType": "divider" }
]
```

A site renders each block by its `blockType`. Block fields can be any fields, blocks included,
except slugs and unique fields; `blockType` is taken in them. Editors add blocks by type and
reorder them by dragging.

## Conditions

A field with a `condition` applies only when a field next to it has a given value:

| Condition | Applies when |
|---|---|
| `{ field: 'kind', equals: 'video' }` | `kind` is `'video'` |
| `{ field: 'kind', in: ['video', 'audio'] }` | `kind` is one of these |
| `{ field: 'external' }` | `external` has a value: not empty, not `false` |

When it doesn't apply, the admin hides the field and it isn't required: a group, array or blocks
field with a condition isn't filled in with an empty value, its required fields and `minRows` aren't
checked, and your `validate` isn't run. A value it already has is kept.

## Rich text

A `richText` field is edited with a toolbar and stored as a document tree, in the shape
[Tiptap](https://tiptap.dev) and ProseMirror use, not as HTML:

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
dividing lines and line breaks, with bold, italic, underline, strikethrough, code and links, and
[images of the media library](media.md#files-in-rich-text). The
API refuses anything else, and links that don't go to `http(s):`, `mailto:`, `tel:` or a path;
other attributes are dropped.

```ts
import { renderRichText, richTextToText } from '@brace-cms/cms';

renderRichText(post.body); // '<h2>Who we are</h2><p>We build <a href="/about"><strong>small</strong></a></p>'
richTextToText(post.body); // 'Who we are\nWe build small', for excerpts and search
```

`renderRichText` escapes all text and writes only the elements above, so its output is safe to
insert into a page. Both helpers work on a server and in the browser.

## Localisation

Name the languages of the content in the config, and mark the fields that differ between them:

```ts
export default defineConfig({
	localization: { locales: ['en', 'bg', 'ar'] }, // the first is the default; or add defaultLocale
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true, localized: true },
				{ name: 'slug', type: 'slug', localized: true },
				{ name: 'views', type: 'number' }, // the same in every language
			],
		},
	],
});
```

A localized field is stored as a value per locale, `{ "en": "Hello", "bg": "Здравей" }`, in drafts,
published copies and versions alike. Codes look like `en`, `bg` or `pt-BR`. The admin shows a
tab for each language above the form, with whether it is missing or out of date, and runs the
fields of right-to-left languages such as Arabic right to left, whatever the language of the admin.

- **Which fields.** Any type, but only at the top level, like `unique` and `access`. A localized group,
  array or blocks field has a whole value per locale, rows and blocks included. A `condition` can't name a
  localized field.
- **`required`** means the default locale has a value. The other locales may stay empty and fall back to it.
- **Slugs.** A localized slug is made from the source field in the same locale, so that field must be
  localized too. It is unique within a locale, not across locales.
- **`validate`** runs once for each locale that has a value, and its message lands on that locale (`title.bg`).
- **Missing** means the default locale has a value and the other doesn't. **Out of date** means the default
  value changed after the other one did.
- **Publishing** is for the whole entry: every locale goes live together.
- **Changing your mind.** Marking a field localized wraps its stored values as the default locale's, when
  the server starts. Turning it off again keeps the default locale's value, and the server refuses to
  start while entries still have values in other locales, so nothing is lost by accident. Old versions
  keep only the default locale's text.
- `locales` is a reserved collection slug.

Reading and writing one locale at a time is described in the [API reference](api.md#languages).

### Machine translation

With a provider in the config, the text of one language can be translated into another. Name exactly one:

```ts
translation: {
	deepl: { key: process.env.DEEPL_KEY! },
	// or Claude; needs `npm install @anthropic-ai/sdk` in your project
	// claude: { key: process.env.ANTHROPIC_API_KEY! },
	// or any server with OpenAI's chat completions API: OpenAI, Mistral, Ollama, LM Studio…
	// openai: { model: 'gemma3', baseUrl: 'http://localhost:11434/v1' },
	// or your own function: gets { texts, from, to, … } and returns as many texts, in the same order
	// translate: async ({ texts, from, to }) => myTranslator(texts, from, to),

	// optional, for every provider
	glossary: [
		{ en: 'checkout', bg: 'каса' }, // how to say it in each language
		{ keep: 'Brace' }, // never translated
	],
	context: 'The website of a bakery. Friendly, short sentences.',
},
```

| Provider | Options |
|---|---|
| `deepl` | `key` (one ending in `:fx` goes to DeepL's free API), `locales` for codes that differ from the uppercased locale (`{ en: 'EN-GB' }`; `en` is EN-US), `glossaries` (ids of glossaries kept at DeepL, by pair: `{ 'en>bg': '…' }`), `formality` |
| `claude` | `key`, `model`, `effort` |
| `openai` | `model`, `baseUrl` (default OpenAI's), `key` (a local server may need none), `jsonMode` |

On an entry's tab for another language, the admin offers:

- **Translate from** the default language, for the values that are missing. Values the language already has are
  not replaced.
- **Translate again what is out of date**, and **Translate again** on one field. These replace the value; the old
  one is in the entry's history.
- **Mark as reviewed**, on one field or all of them ([below](#reviewing-translations)).

Each saves what is on screen as a draft first. The text of localized `text`, `textarea` and `richText` fields is
translated, also inside localized groups, arrays and blocks. Everything else in a translated group or row (numbers,
relations, files) is copied. The result is saved as an ordinary update, with a version, hooks and access rules, and is
marked **to review**. Nothing is published.

- A text over 50,000 characters (one paragraph or heading of rich text, or one whole plain field) is not sent, and a
  translation far longer than its text is not saved. A provider's response is read up to 5 MB.
- The text leaves your server for the provider's. Fields you don't localize are never sent, nor are fields the
  person translating may not read or change.
- A paragraph of rich text is translated as one text, with its bold, links and code marked, so sentences stay whole.
  Code is left as written. If a translation comes back with the marks broken, that paragraph is translated piece by
  piece instead.
- When a glossary term seems to be missing from a translation, the admin says which.
- What a person writes while the provider is working is kept.
- A translation longer than a field's `maxLength` is refused with the usual validation error.
- Requests go only to public addresses, except to your own `openai.baseUrl`, and never follow a redirect.

The work is done by the package `brace-i18n`, which is part of brace-cms.

### Reviewing translations

This works with or without machine translation. Every localized field has a status in each other language:

| Status | Means | Cleared by |
|---|---|---|
| Missing | The default language has a value and this one doesn't. | writing or translating it |
| Out of date | The default language changed after this value did. | changing it, translating it again, or marking it as reviewed |
| To review | A machine wrote it and no person has changed or approved it. | changing it, or marking it as reviewed |
| Up to date | Everything else. | |

- **On an entry**, each field shows its status, with the default language's text under it to compare with.
- **In a list**, the languages are listed with how many entries are missing, out of date or to review. Click one to see
  only those entries. The filter can be saved as a view.
- **Many at once**: tick entries, then choose **Translate** or **Mark as reviewed** and the language.

An entry counts by its worst field. Marking as reviewed doesn't change the text, so it makes no version; the audit log
has it as `entry.approve_translation`. A field with an `access.read` rule is not counted in lists. The counts read
every entry of the collection each time its list is opened.

## Sites

Several sites can share one install, each with its own entries, settings and, if you want, languages.

```ts
defineConfig({
	localization: { locales: ['en', 'bg'] },
	sites: [
		{ name: 'main', label: 'Main site', domains: ['cms.example.com'] }, // the first is the default
		{ name: 'shop', domains: ['shop-cms.example.com'], locales: ['en'] },
	],
	collections: [
		{ slug: 'posts', fields: [/* … */] }, // per site, like every collection by default
		{ slug: 'authors', shared: true, fields: [/* … */] }, // one set of entries for all sites
		{ slug: 'settings', single: true, fields: [/* … */] }, // one settings entry per site
	],
});
```

- **Which site.** The API picks it from `?site=shop`, then from the host the request came through
  (`domains`, without a port; with `trustProxy`, `X-Forwarded-Host` counts), then the first site. An
  unknown `?site=` is a `400`; an unknown host falls back to the first site. So each site's frontend should
  reach the API through its own host name, or send `?site=`.
- **Per site or shared.** A collection is per site unless it has `shared: true`. Entries of a per-site
  collection exist in one site only: another site gets a `404` for their id, slugs and `unique` fields only
  need to be unique within a site, and a relation may point to an entry of the same site or to a shared one.
  A shared collection can't have a relation to a per-site one.
- **Singletons.** A per-site singleton has one entry per site, so its id carries the site: `settings:shop`.
  You never build it yourself: `GET /api/settings?site=shop` works as before, and only the `id` in responses,
  webhooks and release items shows it. A shared singleton keeps the plain slug.
- **Languages.** `locales` on a site limits its languages to some of `localization.locales`, including the
  default one. `?locale=` and the editor's tabs follow the site.
- **Media.** A file belongs to the site it was uploaded in, or is shared with all sites (`shared` on upload,
  or `PATCH` with `shared: true`; a shared file can't be taken back). A site's media library shows its own files and the shared ones.
  `/uploads/…` links work for every file.
- **Roles.** `sites: ['shop']` on a custom [role](access.md#roles) limits it to those sites for per-site collections. Such a
  role can't use releases, which can hold entries of any site. API keys work for all sites.
- **Changing your mind.** When `sites` is added, the existing entries move to the first site (and a singleton `settings`
  becomes `settings:main`). A collection that becomes shared again keeps its entries when only one site has any;
  otherwise, and when a site that still has entries or files is removed from the config, the server refuses to start and
  says what to delete first.

## Singletons

A collection with `single: true` has one entry and no list, for site settings, a footer or a home
page. The API reads and writes it at the collection's path, without an id: `GET /api/settings`,
and `PATCH /api/settings` to create or change it. The admin opens it straight in the editor.
Relations can't point to a singleton.

The admin shows on an entry where it is used. An entry that others point to, in a draft or a published
copy, isn't deleted unless you say so (`?force=1`). The ids left behind read as `null`, and an entry
holding one must drop it before its next save.

```ts
{ slug: 'settings', labels: { singular: 'Site settings', plural: 'Site settings' }, single: true, fields: [{ name: 'siteName', type: 'text', required: true }] },
```
