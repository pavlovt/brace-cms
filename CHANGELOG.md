# Changelog

All notable changes to the brace-cms repository: the `@brace-cms/cms` npm package and CLI, the API
(`apps/api`), the BraceML admin (`apps/admin`), the schema (`packages/schema`), the docs and the release
setup. Dates are release dates.

`@brace-cms/cms` and `@brace-cms/create` (`npm create @brace-cms`) are published, with the same version. The short release notes of
`@brace-cms/cms`, written by Changesets, are in [packages/brace-cms/CHANGELOG.md](packages/brace-cms/CHANGELOG.md). The roadmap is in [ROADMAP.md](ROADMAP.md).

Not every version is on npm: one that is not went out as part of the next one that is. Each version published from
0.5.0 on has a git tag and a GitHub release.

## Unreleased

### Docs

- Site: every docs page has a Markdown copy at `/docs/<page>.md`, `llms.txt` lists them after the reference, `llms-full.txt` has them all in one file, and each docs page links to its copy and to `llms.txt`.
- Site: the home page and the tour have a search button in the header (also Ctrl+K), which searches the documentation
- Site: each page has Open Graph and Twitter tags and Schema.org data, so a shared link shows a title, a description and a picture

## 0.57.3 - 2026-12-29

### Changed

- Admin: the admin calls its API through [torioki](https://pavlovt.github.io/projects/torioki/). Each request of a visitor has a client of its own, so no answer is kept for a later one. ([b2c69a2], [a57c6f7])
- Admin: the list of versions and a webhook's delivery log keep what they showed while they load it again, in place of starting from "Loading".

## 0.57.2 - 2026-12-27

### Fixed

- API: every answer to a signed-in caller that did not say how it may be cached is now `Cache-Control: private, no-cache` with `Vary: Authorization` (the dashboard, the lists of collections, sites and locales, the OpenAPI document, the sign-in routes, drafts and the rest), so a shared cache never keeps what one person was told. Public reads and anonymous answers are as before.

## 0.57.1 - 2026-12-27

### Fixed

- CLI: a program made by `brace-cms build --binary` with Node 26 starts. It stopped with `No such built-in module`.

## 0.57.0 - 2026-12-27

### Changed

- Sign-in (API): brace-auth is 0.6.0 (from 0.3.0) and Hino is 0.29.0 (from 0.28.0). brace-auth now answers with promises, since it also runs on Postgres and MySQL, and the code that asks it awaits them; brace-cms itself stays on SQLite. The database gets brace-auth's new tables (`auth_tickets`, `auth_limits`, `auth_api_keys`) and columns by itself at the next start, and open sessions stay open. A signed-in user can now list and end their sessions (`GET` and `DELETE /api/auth/sessions`, `DELETE /api/auth/sessions/:id`) and change their password (`POST /api/auth/password`). A wrong password or code is counted before it is checked, so tries made at the same moment cannot all be checked.

### Fixed

- CLI: `brace-cms build` works without `@anthropic-ai/sdk` installed. It stopped with `Could not resolve
  "@anthropic-ai/sdk"` since translation with Claude was added; now only translating with Claude asks for the package.
- API: indexes for the media library, newest first, and for clearing out old webhook deliveries. They are made at the next
  start.
- API: the dashboard reads the newest entries of each collection from an index. It read and sorted every entry, and looked
  up every scheduled entry to show ten.
- API: a page after a cursor (`after`) starts at the cursor. It read the list from its front up to there, so the deeper the
  page, the slower it was: some 200 ms in the middle of 100,000 entries, during which every other request waited.
- API: the server ran out of memory at the start, and stopped, when it built the search index or the index of references
  for a large database (seen with a million entries), as it does after an update or a change of the fields. `node:sqlite`
  keeps what a statement hands to a function until the statement ends; the indexes are now built 500 entries at a time.
- Admin: on a narrow screen, a table that is wider than the page shows a shadow at the edge where columns are hidden, so that the columns and buttons at the far side (Disable and Delete on Visitors, for one) are not missed. It still scrolls sideways. (admin)

### Docs

- The documentation and the tour on the website have the layout that the documentation of every project has: the navigation on the left with a search and an advanced search above it, and the theme button at the top right. The guides no longer have the "On this page" list. (site)
- Code on the docs site is highlighted, in the guides and on the front page, in the light and the dark theme. The colours are made when the site is built, so the pages load no script for it. (site)
- A security policy, [SECURITY.md](SECURITY.md): how to report a vulnerability in private, what a report should say, what to expect and which versions get fixes.

### Infrastructure

- `pnpm bench:http` (API) measures requests over HTTP with many connections, on up to a million posts with media,
  versions, languages, webhooks and automations: this version against the same code on Hino 0.29.0 and `main` on plain
  Hono. It lists the statements of each request with their query plans, and takes CPU profiles. See
  `apps/api/bench/http/README.md`.
- API, admin: brace-i18n 0.3.0 comes from npm and no longer from a tarball in `vendor/`. The code is the same.
- API: Hino 0.48.0, from npm and no longer from a tarball in `vendor/`. Its new limit of 1 MiB for a request body is off, so uploads and
  long entries work as before.

## 0.56.4 - 2026-12-24

### Fixed

- A required text, textarea or rich text field no longer takes a value of nothing but spaces or other white space; it is refused as "Required", like an empty one. Values with more in them are stored as typed. An entry that already holds such a value is refused at its next save until the field is filled in; the stock the shop takes is still counted on it. (schema, API)
- Admin: signing in, the one-time code, the reset and sign-in links by email and their pages no longer replace the page with an error when the server can't be reached: the form stays as typed and says so. (admin)
- An entry whose required relation points at a deleted entry can no longer be published by `POST …/publish`, a save with `publish=1`, the bulk Publish or a scheduled publish, as the editor's Publish button and releases already refused it. (API)
- A redirect back to its own path that only adds `#…` or `?…`, directly or through other redirects, is refused as a circle. A redirect from a path with a query may still go to the path without it. (API)

### Infrastructure

- A `.qa-gard` folder: how [qa-gard](https://github.com/pavlovt/qa-gard) tests the admin on a throwaway
  database, with five flows and five fixed bugs of the last hunt put back behind `BRACE_SEEDED_BUG`, to measure
  whether the flows notice them. Off unless that variable names a bug; never set it outside that measurement.
  (testing)
- API: Hino 0.28.0 (the package is now `hinojs`), from `vendor/hinojs-0.28.0.tgz`. The sign-in routers of
  brace-auth are mounted by Hino with its `mount` option, open and listed in `app.mounts()`, where they were
  plain routes that `requireGuards` could not see. They answer as before.
- API: brace-auth 0.3.0. It adds cookie sessions as an option; the API keeps bearer tokens, so nothing changes.

## 0.56.3 - 2026-12-24

### Fixed

- Machine translation has size limits: a text over 50,000 characters is not sent and the translate action says so, a translation far longer than its text is not saved, and no more than 5 MB of a provider's response is read. (API)

## 0.56.2 - 2026-12-24

### Fixed

- Machine translation: an unusable answer, such as an empty one, no longer wipes a value or saves the source text in its place; the field is left as it is. With `brace-i18n` 0.2.0 also: long runs of spaces and deeply nested rich text no longer stall or crash a translation, and glossary terms are found in Chinese, Japanese and Thai. (API)

## 0.56.1 - 2026-12-24

### Fixed

- AI assistance with Anthropic works with Claude Opus 5.5 and 5.6, Sonnet 5.5 and 5.6 and Fable 5.1 and 5.2, which refuse the forced tool the request used: the answer is now asked for with structured outputs, with room for the model's thinking, and a refusal or an answer out of shape is named in the error. (API)

## 0.56.0 - 2026-12-24

### Added

- Reviewing translations (API, admin): a machine translation, or a value that is out of date, can be marked as reviewed as it is, per field or for a whole language (`POST /api/:collection/:id/translations`; logged as `entry.approve_translation`, no new version). An entry shows the status of each localized field, with the default language's text under it.
- Translations of a whole collection (API, admin): lists show how many entries are missing, out of date or to review in each language and filter by it (`GET /api/:collection/translations`, `?translation=bg:missing`), and the bulk actions `translate` and `approve` work on the ticked entries. Fields with an `access.read` rule are left out of the counts and the filter.
- Translating again (API, admin): `POST …/translate` takes `outdated: true` and `fields`, which replace values. A change a person makes while the provider works is kept.
- More translation providers (schema, API): `translation` takes `claude`, `openai` (any server with that API, such as Ollama) or your own `translate` function besides `deepl`, and a `glossary` and `context` for all of them. The work is done by the new package `brace-i18n`, bundled into `@brace-cms/cms`.

### Changed

- Rich text is machine translated a paragraph at a time, with its bold and links marked, instead of piece by piece, so sentences stay whole. (API)
- Requests to the translation provider go through the same guard as webhooks: public addresses only (except your own `openai.baseUrl`), no redirects, and a limit on the answer. (API)
- **Breaking:** confirming a visitor's email takes the password chosen at sign-up: `POST /api/visitors/verify/confirm` `{ token, password }`, so your confirmation page has to ask for it. Before, someone who signed up with another person's address could sign in once the owner opened the link. (API)

### Infrastructure

- `pnpm i18n:check`, also in CI, fails when a text of the admin or the site is missing in a language; `i18n:translate` fills it in by machine and marks it to review.

## 0.55.0 - 2026-12-23

### Fixed

- Text typed while a refused save was on its way is no longer lost, and a late or queued autosave no longer touches the entry opened meanwhile. (admin)
- Only an ended session signs you out; a rate limit or a server error is shown and the session stays. The login page no longer says a link is on its way when the request was refused. (admin)
- A save without a readable entry is refused instead of clearing every optional field, and a bulk change of a number to text no longer clears it. (admin)
- A second pasted image or embed goes after the first instead of replacing it, and a pasted image waits for its alt text. An embed address that is not a URL stays in the dialog. (admin)
- Live preview closes when another entry is opened, a refused new API key keeps the chosen access, an error page of a proxy is shown as an API error, the entry id is encoded in API calls, and the site switcher no longer errors on a backslash path. (admin)
- Emails of automations no longer carry fields that have `access.read` rules; an entry of a collection with a rule, and a shop order, gives them no values at all. The webhook action already did this. (API)
- Restoring an entry from the trash now needs what creating it needs: the role and `access.create`. (API)
- The content type builder writes the new schema file before it changes the database, so a file that can't be written leaves both as they were. (API)
- A field renamed with `renamedFrom` keeps a value already under its new name when the old name holds `null`, and such a `null` no longer stops the server. (API, CLI)
- Comments, edit locks and automatic redirects of a singleton move with it when its collection becomes per site. (API)
- An automation limited to sites now runs for a form sent to one of them. (API)
- The WordPress import keeps text such as `&constructor;` and tags such as `<constructor>` from breaking the post. (CLI, API)
- A moved focal point changes cropped copies of an image, on the server and, within a day, in browsers. (API)
- Searching visitor accounts looks through all of them, not the newest 500. (API)
- A huge `?page` gives an empty page instead of a server error. (API)
- Redirects made by hand can't point to `/\host`, which browsers read as another site. (API)
- A form with a field named `site` keeps both: the field, and the site it was sent to as `submissionSite`. (API)
- `where[field][in]=` with no values matches nothing, not the empty text; the MCP server refuses a list value that holds a comma instead of reading it as two. (API)
- The signed-in home page lists your open tasks even behind 100 newer ones you can't see. (API)
- The docs no longer say AVIF images can be resized: AVIF files can't be uploaded. (Docs)
- A date that doesn't exist, such as 31 February, is refused; so is a number too large to store, which was saved as empty. (schema)
- Automatic slugs keep vowel signs and other marks (Hindi, Thai, Japanese, Korean), and titles with ー or 々 can be saved. Stored slugs don't change; new ones, and the ids of config automations named in such scripts, differ from before. (schema, API)
- Rich text refuses links to `//host`, like other link fields. (schema)
- A config with `min` above `max`, or `minRows` above `maxRows`, is refused at start. (schema)
- A refused rich text value no longer leaves the names sent in it in the server's memory. (schema)
- `import` and `seed` with `--dry-run` no longer create a database at a path that has none. (CLI)
- `rename` says nothing was moved and exits 1 when its input ends without an answer. (CLI)
- A port above 65535 is refused by `start`, `dev` and the single-file build. (CLI)

### Infrastructure

- The tests of `create-brace-cms` load again. (create)

## 0.54.0 - 2026-12-23

### Changed

- The routes are Hino controllers (API): every route of the API except the sign-in routes of `brace-auth` is a method of a [Hino](https://github.com/pavlovt/hino) controller behind a guard, registered on the same Hono app, and a controller route without a guard stops the boot. The paths and the answers are the same, errors included (`{ "error": "code" }`), and measured in process so is the speed. `createApp` of the API and `close()` of `createCms` now return a promise: `await cms.close()`. Hino is bundled into `@brace-cms/cms` until it is on npm. See [docs/hino-plan.md](docs/hino-plan.md).

## 0.52.1 - 2026-12-25

### Fixed

- Security: an upload that starts with a row of comments and is no SVG (`<!---->` thirty times, some 200 bytes) no longer keeps the server busy for seconds, or with more comments for good, answering nobody meanwhile. Anyone who may upload media could send one: an admin, editor or author, a role with `media`, or a write key for every collection. The check that tells an SVG from its first 1,024 bytes took time that doubled with each comment; it now takes a fraction of a millisecond and knows the same files. The WordPress import and the AI alt text use the same check. (API)

## 0.52.0 - 2026-12-22

### Added

- Links to your own screens in the admin's navigation (schema, API, admin): `admin.links` in the config takes a `label` (a text, or one per language of the admin), a `url`, the `roles` that see it (default: everyone signed in) and `newTab`. The `url` is a path on the same origin or an `https:` URL; `defineConfig` refuses anything else, such as `javascript:`, `//host` or backslashes. `GET /api/auth/me` has the signed-in user's `links`. brace-cms never requests the address, and hiding a link protects nothing: the screen checks the caller itself. Docs: [Links from the admin to your screens](docs/guide/integration.md#links-from-the-admin-to-your-screens).

### Docs

- The roadmap plans a way from the admin to a company's own screens, which stay in the company's app: links in the admin's navigation (`admin.links`, per role), then a framed page with a short-lived token scoped to the link, the user and the site, and pages described as data only with the plugin API. Custom components inside the admin are not planned. (roadmap)
- A guide to [adding brace-cms to an app or a site](docs/guide/integration.md) that already exists: inside a Node app with `createCms` (`node:http`, Express, Hono), beside an app behind a proxy, or read from a site on another host, with a recipe for SvelteKit, Next.js, Nuxt and Angular and how sign-in sits next to the app's own. Getting started, the deployment guide, the package README, `llms.txt` and the documentation site's home page point to it. Tests cover what it shows of `createCms`. (docs, site)

### Infrastructure

- The release workflow no longer fails when there is a changeset: Changesets ran `@biomejs/biome` as a command to format the changelogs, which Biome doesn't format anyway, so its formatting is off. (release)

## 0.51.2 - 2026-12-19

### Fixed

- **API:** `GET /api/trash` and `GET /api/releases/:id` no longer show the title of an entry that the caller may not read, or the title taken from a field the caller may not read. The entry is listed by its id; in a release the `status` is hidden too when the entry itself is unreadable. A role that may delete or publish it can still restore or release it.
- **Admin:** a release no longer shows a "Draft" badge for an entry whose status the API hides because the caller may not read it.

### Docs

- **Docs:** the API and access guides say that `depth` with `?draft=1` fills in a related entry as a draft only for a caller who may read that collection's drafts, and that a release lists an entry the caller may not read by its id.

## 0.51.1 - 2026-12-19

### Fixed

- **API:** `depth` no longer fills in the draft of an entry in a public collection for a caller who may not read that collection's drafts (a role or write key that may read the posts' drafts but not the authors' drafts, with `?draft=1`). The caller gets the published copy, or nothing for an entry never published. It applies to single entries, lists and the MCP tools that use them.
- **API:** `GET /api/:collection/:id/references` of a shared entry no longer lists the entries of a site that the caller's role may not use, which `?site=` could ask for.

## 0.51.0 - 2026-12-19

### Added

- Digital downloads in the shop (schema, API): `productFields({ downloads: true })` adds a `downloads` field of private files to a product, read by users only. An order that is paid or fulfilled gives its buyer links to the files its products have now: `GET /api/shop/orders` lists `downloads` (`filename`, `mimeType`, `size`, `url`, `expiresAt`, `remaining`) with each of a visitor's orders (only in a shop whose products have the field), and the confirmation email holds full links when `url` is in the config, which is how a guest gets them. A link is signed for one file and one order and asks the order each time: a full refund or a cancel ends it (`404`), and each order may download a file `shop.downloads.times` times (default 10, then `410 used_up`; a `HEAD` is not counted). Emailed links work for `shop.downloads.days` days (default 7). `defineConfig` refuses a `downloads` field that is not private, not `many`, localized or without a read rule. Docs: [Digital downloads](docs/guide/shop.md#digital-downloads).

## 0.50.0 - 2026-12-19

### Added

- Attachments (admin, CLI): an upload field for several files of any kind lists them by name, size and type, and files dropped onto any upload field are uploaded to the library and attached (an image without alt text waits in the library). `npm create @brace-cms` gives pages and posts an `attachments` field.

### Docs

- The media guide covers attachments and a download list for a site, images and links to files in rich text, and private files; the security guide lists the rules private files keep; the API reference and `llms.txt` have the new parameters.

## 0.49.0 - 2026-12-19

### Added

- Files in the rich text editor (admin): the toolbar has an Image tool, which picks an image from the media library and asks for its alt text (with an image selected, it changes the alt text), and a Link to a file tool, which links the selected words, or the file's name, to a file of the library. A file pasted or dropped into the text is uploaded to the library and put in: an image after its alt text is given, any other file as a link.

## 0.48.0 - 2026-12-19

### Added

- Images and files in rich text (schema, API): a rich text document may hold an `image` node, `{ media, src, alt, width?, height? }`, which names a file of the media library by its id and its own address and needs alt text; anything else is refused, and so is a file that is missing, of another site, not an image or private (`no_file`, `file_type`, `private_file`). `renderRichText` writes it as `<img … loading="lazy">`, and its new `uploads` option puts the address of the brace-cms server in front of images and of links to files (`/uploads/…`). A file that a text shows or links to can't be deleted while the text holds it, like one in an upload field (the references index is rebuilt once on the next start). `richTextFiles(doc)` lists them.

## 0.47.1 - 2026-12-19

### Added

- Private files in the admin: the media library marks private files with a lock, a file's details have a Private box (its address then shows a signed link, with a note that it stops working), and files can be uploaded as private. An upload field with `private: true` offers private files only in the picker and makes the files uploaded there private.

## 0.47.0 - 2026-12-19

### Added

- Private files in entries (API, schema, admin): `depth` fills a private file in only for a signed-in caller (a user, an API key, a visitor, a hook) who may read the entry and the field, with a signed link as its `url`; for an anonymous caller or a preview link the file is `null`, as if it were not there, so no response a cache may keep holds a link. An upload field with `private: true` takes private files only (`not_private` otherwise).

## 0.46.0 - 2026-12-19

### Added

- Private files (API, schema): a file of the media library can be marked private, on upload (`private=1`) or with `PATCH /api/media/:id` (`{ "private": true }`). It is then no longer served at its plain address: only a link signed for that one file opens it, `/uploads/<id>/<filename>?expires=…&sig=…`, which stops working one to two hours after it was made; anything else is a `404`, and the answer is `cache-control: private, no-store`. Private files are listed (`GET /api/media`, `/folders`, `/tags`, `/:id`) only for those who may change media, who get the signed link as `url` and may filter with `private=1` or `private=0`. A private image is never sent to the AI provider for alt text (`409 private_file`), and exports and imports keep the mark. `Media` has a `private` field.

## 0.45.0 - 2026-12-19

### Added

- `brace-cms check [--json]` (CLI): loads and validates the content model alone, with no database or environment, and prints the collections and their fields, or `{ ok: false, error }`. Exit 0 valid, 1 invalid, 2 could not run. Projects made with `npm create @brace-cms` get a `check` script. (CLI)
- The MCP server (API): `describe_collection` lists the fields of the collections a key may read (names, types, select options, relation targets; fields with an `access.read` rule are left out), `list_entries` and `get_entry` take `select` and `depth`, and `search_entries` takes `limit`, `page`, `select` and `depth`. (API)
- `llms.txt`, the reference for AI assistants, ships in the package (`dist/llms.txt`, also `@brace-cms/cms/llms.txt`) and is served at `/llms.txt` on the documentation site; `npm create @brace-cms` writes an `AGENTS.md` that points to it and lists the commands. (CLI, docs, create)

### Fixed

- The MCP server's `list_entries` told assistants to filter with `equals`, which the API refuses, and turned a bare value into `equals`; both are `eq` now, and the description lists every operator. (API)

### Docs

- A guide for working with AI assistants: the MCP tools, a client configuration, `llms.txt` and `brace-cms check`. (docs)
- `examples/store`: a bilingual (English and Spanish) coffee shop with a blog, search, a contact form and content pages, built on one brace-cms backend with SvelteKit, Next.js, Nuxt and Angular (server-rendered), and one Playwright suite that all four pass. The React, Vue and Angular sites use re-runes (`persisted` cart, `resource` for the lists), and SvelteKit, Nuxt and Angular write their templates in BraceML. The shop guide links to it. (examples)

## 0.44.0 - 2026-12-18

### Added

- Shop in several languages: `POST /api/shop/checkout` takes a `locale` (one of `localization.locales`), and `{locale}` in `shop.successUrl` and `shop.cancelUrl` becomes it, or the default locale. The titles sent to Stripe are in that language, and so is Stripe's page where Stripe has the language. Orders still record the titles in the language of the checkout. (schema, API)

## 0.43.4 - 2026-12-18

### Fixed

- On a phone the admin's top bar was 16 px wider than a 375 px screen on every page, so Log out was cut off and the page scrolled sideways, and the menu stayed open over the page after a link in it was used. The bar now fits and wraps, and the menu closes after each link. (admin)

## 0.43.3 - 2026-12-18

### Fixed

- The list of a collection no longer shows, or sorts by, a field the role can't read: no column, no choice in Columns, and `?sort=` naming one falls back to the default order instead of an error page. (admin)
- The account page lists a user's passkeys again, with their Remove button: the admin's passkey relay turned the list into an object. (admin)

### Infrastructure

- More end-to-end tests of the admin: passkeys (with a virtual authenticator), field access, the author role, the other field types of a page, Preview and Live preview, the leave question on keys, webhooks, users, redirects, automations and the content model editor, the flag switch over a newer draft, the AI page after a session ended, a visitor's two-factor login, variant prices and the SKU rule, four more pages in the smoke list, a save from the old page after someone took the entry over, the `emailFrom` and `siteUrl` settings in the mail, a visitor deleted who has an order, and the admin on a 375 px screen. (admin e2e)
- `pnpm check` of the admin compiles the translations first, so it passes on a clean checkout, where CI failed on the missing `src/lib/paraglide`. (admin)

## 0.43.2 - 2026-12-18

### Fixed

- A variable declared in `env` whose name looks like a secret (`key`, `secret`, `token`, `password`) is treated as secret unless it says `secret: false`, so forgetting the flag doesn't show it to admins. (API)

## 0.43.1 - 2026-12-18

### Fixed

- Settings applied from the admin (`emailFrom`, `siteUrl`): only an admin user may create, change, publish or delete them, since a role or key that may change flags could otherwise point password-reset links at its own host; `emailFrom` is a bare address (a display name broke the SMTP envelope); they take no per-site or per-locale overrides. (API, schema)
- The Flags tab's switch no longer publishes a draft that someone saved after the page was loaded; it answers that the flag changed. (admin)
- The AI configuration page shows "invalid values" only for a refusal of the values, and sends an expired session to the login page. (admin)

## 0.43.0 - 2026-12-18

### Added

- The Backups page has a Delete button with a confirmation, for `DELETE /api/backups/:name`. (admin)

## 0.42.3 - 2026-12-18

### Infrastructure

- The admin `sessions` table has indexes on `user_id` and `expires_at`, so removing a user and sweeping expired sessions don't scan it. (API)

## 0.42.2 - 2026-12-18

### Fixed

- A stock count the shop takes at a sale or puts back on a cancel no longer writes a `save` version of the product, so sales don't push editors' saves out of the 100 versions the history keeps. (API, shop)

## 0.42.1 - 2026-12-18

### Fixed

- A comment, a schedule or another answer of the entry page made edits that were not saved count as saved, so leaving the page did not ask. (admin)

## 0.42.0 - 2026-12-18

### Added

- **CLI:** `brace-cms doctor` has a `warn` result that doesn't change the exit code and a new `ai` check: with `ai` in the config and its key variable unset it warns, since the key is optional. `--json` results carry `warn: true`.

## 0.41.0 - 2026-12-18

### Added

- **API, schema, admin:** settings from the admin. The string flags `emailFrom` and `siteUrl` are applied by brace-cms itself: they replace `email.from` as the sender of its mail and `url` in the links of its password-reset and magic-link mails, checked on save and on use, and never public. The Flags tab marks them. This completes the feature flags phase.

## 0.40.0 - 2026-12-18

### Added

- **API, admin:** the shop is finished (built into core behind `shop`, see the Shop guide). After a security review: cancelling an order puts back exactly the stock the webhook took, once; refunds use the checkout's own payment and cap at what was charged; a pending Stripe refund is recorded only once it succeeds; open checkouts are also capped per IPv6 /48, with a share kept for signed-in callers. Subscriptions are not covered. The home page lists the AI, shop and production features.

### Changed

- **API:** a webhook, or an automation's webhook action, no longer carries the entry of a collection whose `access.read` is a function, nor of the shop's orders: the payload has the collection and id only, since a webhook has no reader to ask. Collections that are public or have no read rule are unchanged.

### Fixed

- **API:** a visitor's data export no longer includes an order whose published copy names another visitor.

### Docs

- **Docs:** a Security guide section on the shop, a step-by-step shop setup, and the roadmap's shop section marked done.

## 0.39.0 - 2026-12-18

### Added

- **API:** a visitor's data export now carries their shop orders and checkouts, and deleting a visitor account keeps the orders but clears the link to the visitor. Completed checkouts older than 90 days lose their email, address and visitor link. `shop.maxPerCustomer` (default 10) limits how many units of one product an address or visitor can hold in open checkouts, and addresses are counted by their IPv6 /64.

### Fixed

- **API:** shop fixes from the review. A stock write that kept conflicting no longer makes the order without taking the stock; Stripe tries again. Delayed payments (SEPA and similar) keep their stock for up to 14 days instead of 35 minutes. A paid session whose id was not saved is found by its own checkout id, and a refund that arrives before its order is retried. A stock change no longer moves a product's `publishedAt` or adds a publish version, a guest's address and browser are not kept in the audit log, and a variant that was deleted before payment is noted on the order.

## 0.38.0 - 2026-12-18

### Added

- **API, admin:** shop refunds and orders. `POST /api/shop/orders/:id/refund` (admin only) refunds all or part of an order through Stripe, with an idempotency key so a double click is one refund, and records it without double counting the webhook. `POST /api/shop/orders/:id/cancel` cancels a paid order and puts its stock back. `GET /api/shop/orders` lets a signed-in visitor list their own orders, with a safe set of fields. The order page in the admin gets an Order panel with the state, the refunded amount, and Refund and Cancel buttons with confirmations; `/api/auth/me` carries the shop's collection names and currency.

## 0.37.0 - 2026-12-18

### Added

- **API:** `POST /api/shop/stripe`, the shop's Stripe webhook. It checks Stripe's signature on the raw body (300 s tolerance, test or live key matching the event) and makes the order only from a paid `checkout.session.completed` or `async_payment_succeeded`, once however often Stripe retries. In the same transaction it lowers the stock of the product or variant (never below zero; a shortfall is written on the order) and closes the checkout's reservations. Expired and failed sessions free their stock, `charge.refunded` raises the order's `refunded` and marks it `refunded` when it is full, and the customer and the `shop.notify` addresses get an email. An amount that differs from the checkout is still recorded, with a note.

## 0.36.0 - 2026-12-18

### Added

- **API:** `POST /api/shop/checkout`, on when `shop` is configured. It takes products and quantities, reads the prices from the published entries (never from the request), reserves stock for 35 minutes in one transaction, and opens a Stripe Checkout session; the visitor is sent to Stripe's hosted page. Rate limits per address, a cap on open checkouts, and a refusal when stock is short (`409 out_of_stock`). No order is made yet; that comes from Stripe's webhook.

## 0.35.0 - 2026-12-18

### Added

- **Schema, API:** the shop's data model, behind a new `shop` config. `productFields()` gives a product collection a price, a unique SKU, stock and variants; `ordersCollection()` gives an admin-only orders collection with state, lines, totals and refunds. `defineConfig` checks both against the `shop` settings (currency, success and cancel URLs, notice addresses, shipping countries), `shop` is a reserved slug, and the Stripe keys are read from environment variables (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, or the names set in `shop.stripe`), which the boot check and the Environment tab list. Checkout, the Stripe webhook and refunds follow.

## 0.34.0 - 2026-12-18

### Added

- **Schema, API, admin:** a `money` field. It stores `{ amount, currency }`: the amount as a whole number of the smallest unit (cents), never a decimal, and a three-letter currency code, which the field can fix with `currency`. `min` and `max` limit the amount. Lists filter with `where[price.amount][gte]=1000` and `where[price.currency][eq]=EUR`, and sort with `sort=price.amount`. The admin has an amount input that follows the currency's decimals and a currency picker, and the issue messages, builder, diff view, types, OpenAPI and docs know the field. It is refused in forms and never sent to an AI provider.

### Fixed

- **Schema, API:** a request body with a key that every object has (`constructor`, `toString`) crashed the validation with a 500. It is now refused as an unknown field with a 400.

## 0.33.0 - 2026-12-18

### Added

- AI assistance in the admin (admin): a Suggest SEO button in the SEO group with Undo, a Draft with AI sheet on new entries (fills only empty fields), Suggest alt text in the media details, a Configuration > AI tab (provider, key variable status, default limits) and per-user AI limits on the Users page. AI results change the form like typing, so unsaved-changes protection works as before. This completes AI assistance.

## 0.32.1 - 2026-12-18

### Changed

- The AI key variable is declared but not required at boot: a deployment with `ai` configured and no key starts, and the AI buttons answer `ai_key` until it is set. (API)

### Fixed

- AI suggestions on a localized site read localized rich text and group fields (they were left out of the prompt unless the request used `?locale=all`); what is sent is capped at 32,000 characters of JSON, `email` fields are not sent, zero-width and bidirectional-control characters are removed from answers, and an `http:` provider address to a public host is refused when an API key is sent. (API, schema)

## 0.32.0 - 2026-12-18

### Added

- AI assistance, drafts and alt text (API): `POST /api/:collection/ai/draft` fills the empty text, number, select, date and tag fields of a new entry from a prompt (nothing is stored; invalid answers are dropped and listed), and `POST /api/media/:id/ai/alt` describes a raster image in a given language. Both follow the same gate, limits and audit as the SEO endpoint. Images are sent to the provider; the guide says so.

## 0.31.0 - 2026-12-18

### Added

- AI assistance, first part (API, schema): `ai: { provider, model, baseUrl?, apiKeyEnv?, roles?, limits?, timeout? }` in the config (OpenAI-compatible or Anthropic; the key is read from an environment variable and never stored) and an `ai: false` flag per field. `POST /api/:collection/ai/seo` and `/:id/ai/seo` suggest an SEO title and description from the values you post, for signed-in users in `ai.roles`; hidden and `ai: false` fields are never sent. Request limits per user (10 a minute, 200 a day by default) can be set in `GET/PUT /api/configuration[/ai]` and `PUT /api/users/:id/ai`; `/api/auth/me` reports them. See the new AI guide.

## 0.30.0 - 2026-12-18

### Added

- Environment tab in the admin (admin): Configuration > Environment (admins only) shows the declared variables with their status, the config values that must be set and the flags in force; secrets show as hidden and never with a value or length. The API keys page has a checkbox for the `environment` option. This completes the environment checks.

## 0.29.0 - 2026-12-18

### Added

- Flags tab in the admin (admin): Configuration > Flags lists every flag with its effective value, switches for boolean flags, a confirm for `production` flags, last change and last read, a stale badge, a warning when a value looks like a secret, a New flag form and an export. Editors and authors see it read-only. System collections no longer show in the sidebar, the dashboard or the builder.

## 0.28.0 - 2026-12-18

### Added

- `brace-cms config diff <url-a> <url-b>` (CLI): compares the environment status of two deployments (variables only on one side, set or missing, differing non-secret values, config values, flags); tokens come from `CMS_TOKEN_A` and `CMS_TOKEN_B`, secrets are never printed, exit 0 equal, 1 different, 2 error; `--ignore NAME` skips variables. The server and the single-file build now pass their version to the environment route. (CLI)

## 0.27.0 - 2026-12-18

### Added

- Environment status over the API: `GET /api/configuration/environment` returns the declared variables (a value only for set, non-secret ones), the config values that must be set and the flags, for admins and for API keys made with the new `environment` option (`POST /api/keys { environment: true }`, admins only). The key opens nothing else. The response carries the brace-cms version. (API)

## 0.26.1 - 2026-12-18

### Changed

- The boot check of 0.21.0 refuses more than the `cache.purge` token: a core variable that does not fit its type (`PORT` must be a port number, `CMS_API_URL` and `ORIGIN` URLs, `XFF_DEPTH` a number), and an empty S3 key, `email.smtp.host`, DeepL key, form captcha secret or purge zone, service or URL. A host that sets `PORT` to a named pipe (such as iisnode) needs another way to start. (API)

### Fixed

- `brace-cms export`, `import` and `seed` carry the entries of the `feature-flags` system collection; before, export left them out and import refused them. (API, CLI)
- A cache purge also covers the lists of the collections that embed the changed entry, so a response whose tag header was shortened (over 8000 bytes) no longer keeps stale data. (API)

## 0.26.0 - 2026-12-18

### Added

- Flags in the admin's data (API): `GET /api/configuration/flags` lists every flag (config default, entry, effective value, last change, last read, stale after 30 days without a read, a warning when a value looks like a secret) and `GET /api/configuration/flags/export` downloads them as JSON. Reads of `GET /api/flags` are tracked in memory and saved once a minute.

## 0.25.0 - 2026-12-18

### Added

- Typed flags (schema client, CLI): `brace-cms types` writes a `flags` member into the generated schema type and leaves system collections out; the client gets `readFlags({ site, locale })`, typed from it.

## 0.24.0 - 2026-12-18

### Added

- Feature flags (API, schema): with `flags` in the config, `GET /api/flags` returns the flags for a site and locale, from the config defaults and the published entries of a `feature-flags` system collection (overrides per site and locale). Anonymous callers get only public flags, cached for 10 seconds and tagged `flags`; the `flags` tag is purged when a flag is published. Editors and authors can read flags but not change them, releases leave system collections out, and `cms.schema.json` never holds the collection. See the new flags guide.

## 0.23.0 - 2026-12-18

### Added

- `brace-cms doctor` (CLI, API): checks a deploy before it goes live: the declared environment variables, that the database can be written, the storage, an SMTP handshake (no mail is sent), enabled webhooks and the cache purge provider. One line per check, `--json` for scripts, exit 0 when all pass, 1 when one fails, 2 when it can't run.

### Changed

- API: `If-Match` no longer accepts the `updatedAt` tags of 0.18 and before (promised until 0.21.0); a request that sends one gets `412`. Use the `ETag` the API returns, which names the revision.

## 0.22.0 - 2026-12-18

### Added

- Cache purge from the admin and the API: a `cache` permission (built-in admins, or `cache: true` on a custom role), `GET /api/configuration/cache` (state and recent purges) and `POST /api/configuration/cache/purge` (everything, or one collection). The admin gets a Configuration section with a Cache tab and a Purge cache button on cached collection lists. `configuration` is now a reserved collection slug.
- A `purge` automation action (`{ purge: { tags, collections } }`): saved only by roles with the `cache` permission, and it runs only when its `as` role has it.

## 0.21.0 - 2026-12-18

### Added

- Environment variables (API, schema): the config and modules can declare the variables they need with `env` (type, `required`, `secret`, description). `createApp` checks them at boot and stops with one error that lists every missing or malformed variable and where it is declared, never showing a value. A configured `cache.purge` provider now requires its token variable to be set.
- Feature flags, first part (schema): `flags` in the config declares flags (boolean, string, number or JSON) and is validated by `defineConfig`; `withSystemCollections` and `flagsCollection` build the `feature-flags` system collection. Nothing serves flags yet.

## 0.20.0 - 2026-12-18

### Added

- Cache invalidation (API): with `cache.purge` set, publishing, unpublishing or deleting a published entry, moving a published entry in an orderable collection, adding or removing a redirect, and a change of locales or sites purge the CDN by tag, once per batch and after the commit. Entries that embed the changed one are purged too. A failing CDN never fails a save. A `url` purge header can use `{tags}`.

### Infrastructure

- Linting and formatting with [Biome](https://biomejs.dev) (`biome.json`, one root dev dependency): `pnpm lint` runs in CI and `pnpm format` / `pnpm format:check` cover TypeScript, JavaScript and JSON (not `.svelte`, Markdown or generated files). Two names that shadowed globals were renamed (`escape` in the rich-text HTML, `valueOf` in a test).
- Tests for the argument parsing, environment settings and exit codes of the CLI (help, version, unknown options and commands, invalid ports, `--db` and `CMS_DB`, import, seed, export, backup, `reset-two-factor`). The API tests and the admin e2e specs wait for the result (`vi.waitFor`, a mail that arrives, the network going idle) instead of sleeping for a set time, except where a call must not happen or a clock tick is needed. (CLI, API tests, admin e2e)
- The benchmark (`pnpm bench`, API) runs on a file-backed WAL database in a temporary folder instead of memory, and times a filter on an unindexed field, publishing, sign-in and session lookup, and reads sent together with writes.

## 0.19.2 - 2026-12-18

### Fixed

- Editing without losing work, second round: JSON that is not valid in a language that is not on show (or in a row that was removed) no longer slips past the save, the autosave and the leave question, and a language tab with such JSON is marked; a save after the session ended keeps the form and says to sign in again instead of treating the login redirect as stored; a failed autosave is not sent again after a manual save, a reload or for another entry, nor while a save is on its way; the rows of a locked or read-only entry can't be dragged; moving the stage and restoring a version wait for an autosave on its way instead of getting a conflict; taking over an entry keeps what was typed before the lock was seen; the delete buttons of visitors and automations wait for the answer, and the forms of the entry page wait one by one. (admin)

### Docs

- The guide says the entry lock is enforced only in the admin's browser, so `If-Match` is the only protection against overwriting. (API, admin)

## 0.19.1 - 2026-12-18

### Fixed

- A write's `ETag` names the revision that write made, not the entry as it is when the answer is sent, so a client that saved while another write came in (an after hook was still running) no longer gets the other write's tag and overwrites it with its next save. A publish, or a release, is refused with `409 stage` when the entry was moved to another stage while its rules ran. An automatic slug is made again in the transaction also when a `beforeChange` hook changed the data. A `412 stale` adds the current `revision` and sets the current `ETag`. An entry brought back by an import continues its revision instead of starting at 1 again, and `brace-cms rename` and the builder raise the revision of the entries whose values they move or delete. (API)

## 0.19.0 - 2026-12-17

### Changed

- The `ETag` of a draft, and the `If-Match` checked against it, is now the draft's revision (`"7"`). Each write of the draft raises it (save, autosave, translation, restored version, trash restore, import); publishing, unpublishing and stage moves leave it as it is. Two writes in one millisecond no longer share a tag. The `updatedAt` tags of 0.18 and before are accepted until 0.21.0. A `revision` column is added to `entries` and `trash` when the database opens; older versions ignore it. The admin reads the new tag. (API, admin)

### Fixed

- A write whose entry changed while its rules, hooks or checks ran is refused with `409 conflict` (`412 stale` with `If-Match`) instead of overwriting or publishing an unchecked draft (PATCH, bulk set, release, publish, stage, restore, delete). An automatic slug taken meanwhile gets the next suffix instead of a 400; a relation or file deleted meanwhile is refused with 400. Versions, redirects and webhook deliveries are written in the entry's transaction, and webhooks are sent only after it commits. (API)

## 0.18.0 - 2026-12-17

### Added

- `cache.purge` config option: Cloudflare, Fastly or an address of your own (such as Varnish) to purge cache tags through, with tokens read from environment variables at send time; purges are sent, retried and logged through the webhooks' delivery queue. Nothing triggers a purge yet. (schema, API)

## 0.17.0 - 2026-12-17

### Added

- Public cached reads and anonymous `GET /api/redirects` carry `Cache-Tag` and `Surrogate-Key` headers (`collection:`, `list:`, `entry:`, `brace`) for purging a CDN by tag; an entry hidden by a rule leaves no tag. (API)

## 0.16.0 - 2026-12-17

### Changed

- The newest 50 publish versions of each entry are kept (`versions.keepPublished`, `false` keeps all); older ones are deleted when the entry is published. Finished webhook deliveries and their tries are deleted after 30 days (`webhooks.keepDays`, `false` keeps all); pending ones never. (API, schema)
- Payloads of `entry.publish` and of automations' webhooks leave out fields with an `access.read` rule, since a webhook has no reader to check. (API)

### Fixed

- Autosaves squash for 10 minutes from the first autosave of a run, so a long editing session no longer collapses into one version. (API)

## 0.15.0 - 2026-12-17

### Added

- `DELETE /api/backups/:name` for admins (logged as `backup.delete`) and a `backups.keep` option (default 14, `false` keeps all) that deletes the oldest backups after each new one. (API, schema)

### Changed

- Backups made with `POST /api/backups` run in a worker thread, so the server keeps answering during a long copy, and a failed backup leaves no file behind. (API)

### Fixed

- The search index and the table of references are rebuilt on start after `brace-cms rename` or a move to a site wrote entries without the server's triggers. (API, CLI)

## 0.14.0 - 2026-12-17

### Added

- Validation issues carry a code and parameters: the API's `invalid` answers add `details` next to `issues` (which is unchanged), `CmsError.details` carries them for clients, and the admin shows them in English, Bulgarian and Arabic; custom `validate` messages stay as written. (schema, API, admin)

## 0.13.0 - 2026-12-17

### Changed

- A field's `access.read` rule always receives the stored document, with relations and uploads as ids, also when the read has `depth`; a hidden relation or upload field is never loaded, and each related row's rules run once per read. (API)
- Deleting a media file that entries still use (in drafts, published copies or the trash, at any depth) is refused with `409` and the list of those entries, which the media library shows. (API, admin)

## 0.12.4 - 2026-12-17

### Fixed

- Deleting a trash entry for good, forgetting a visitor, and deleting an automation, webhook or release happen in one transaction, so a crash can't leave half-deleted rows; the admin's unpublish, stage move and version restore send `If-Match`, so a stale page gets a conflict message instead of overwriting. (API, admin)

## 0.12.3 - 2026-12-17

### Fixed

- A Mastodon embed is rendered as a frame only when its server is in `embeds.mastodon`: pass `mastodon` to `renderRichText(doc, { embeds: true, mastodon })` and `embedFrame(embed, { mastodon })`, otherwise it stays a link. (schema)

## 0.12.2 - 2026-12-17

### Changed

- The focal point can be set with the arrow keys and Enter no longer pins it to the corner; the rich text toolbar is one tab stop; the builder's field buttons sit outside the `<summary>`; confirmations and the link and embed questions are dialogs, not the browser's; failed requests show a message and buttons wait while a request is sent. (admin)

### Fixed

- Arabic layout: side panels, close buttons, table headings, select check marks, tooltips and the mobile menu follow the reading direction, and select lists are no longer left-to-right. (admin)
- Rich text is read-only when the entry is; a failed save, publish or stage keeps the form and shows a message instead of the error page; the autosave shows which field is wrong and retries when you are back online; switching language keeps JSON that is not valid yet; a locked entry is read-only from the first paint. (admin)

## 0.12.1 - 2026-12-17

### Changed

- Reading a list with `depth` or a tree path looks up files, related entries and parent pages in a few batched queries instead of one per entry, and a field hidden by `access.read` no longer has its relations or files loaded. (API)

## 0.12.0 - 2026-12-17

### Added

- `--host` / `HOST` for `start` and the single-file build; `start` and the single-file build stop gracefully on SIGINT/SIGTERM (open requests get 10 seconds, then the database is closed, and the `dev` parent forwards the signal). (CLI)

### Changed

- `sharp` is an optional peer dependency of `@brace-cms/cms`; new projects use `NodeNext`, guard the S3 storage block with `S3_BUCKET`, and their `cms.config.ts` type-checks. (CLI, scaffold)

### Fixed

- A config error thrown by `defineConfig` is reported cleanly; empty `CMS_DB`, `PORT` and `CMS_API_URL` count as unset, and a trailing slash of `CMS_API_URL` is stripped; `build --binary` checks `postject` first, creates the output folder, removes a failed copy and finds optional packages in the working directory; `cms.close()` stops the webhook and scheduler timers, which no longer touch a closed database. (CLI, API)

## 0.11.1 - 2026-12-17

### Changed

- Lookups of published entries by a unique field or slug, a tree's parent, and descending lists, and the purges of release items, redirects, webhook attempts, visitor sessions and automation runs, now use an index instead of scanning or sorting; the indexes are upgraded when the database is opened. Entries with an equal sort value now come out by descending id in a descending sort. (API)

## 0.11.0 - 2026-12-17

### Changed

- A required `many` relation or upload now refuses `[]` (`422`), and a validation error for a `null` or non-object group, row or body reads `Required` or `Must be an object` instead of `Unknown field`. (schema, API)

### Fixed

- A group, array or blocks field whose `condition` is false is no longer filled with `{}`/`[]` or checked for required subfields and `minRows`; a field's own `validate` skips fields whose condition is false and now also runs inside localized groups, arrays and blocks. (schema, API)

## 0.10.0 - 2026-12-17

### Changed

- SVG uploads are a download unless asked for as an image (`Sec-Fetch-Dest: image`); the API and the admin send `nosniff` and `Referrer-Policy: same-origin`, and the admin `X-Frame-Options: SAMEORIGIN`; backup downloads are written to the audit log. (API, admin)

### Fixed

- Rich text embeds are written as a sandboxed `<iframe>` that brace-cms builds from the link on the provider's own host, never from the stored embed code (a stored `<script>` or `onerror` ran on the site); `embedFrame()` does the same for embed fields. Bluesky and Mastodon posts are now fixed-size frames. (API, schema)

## 0.9.0 - 2026-12-17

### Changed

- Turning two-factor on or off, removing a passkey and unlinking a provider now ask for the password again (a sign-in under 10 minutes old for an account without one) and end the account's other sessions and pending code steps, from brace-auth 0.2.0. This holds for admin users and for site visitors (`POST /api/visitors/two-factor/enable|disable`, `DELETE /api/visitors/passkeys/:id`); calls without `password` now get `401`. The account page has the password fields. (API, admin)

## 0.8.0 - 2026-12-14

### Fixed

- Server-side request forgery: webhooks, automations' calls, oEmbed lookups and the WordPress image download now go through one `safeFetch` helper that refuses loopback, private, link-local, carrier-grade NAT, cloud metadata (`169.254.169.254`) and reserved addresses, in every spelling (`2130706433`, `[::ffff:127.0.0.1]`, NAT64, 6to4), connects to the very address it checked (no DNS rebinding), checks every redirect by the same rules and drops credentials on a redirect to another site. This changes behaviour: a webhook or automation aimed at an intranet address now fails with "… is a private address" unless the new config option `webhooks.allowPrivate: true` is set, which also covers oEmbed and the import. These calls don't use `HTTP_PROXY`, so a server that reaches the internet only through a proxy can't make them. (API, schema)

## 0.7.2 - 2026-12-14

### Infrastructure

- The admin's templates type-check clean with `braceml check` (BraceML's own type check, which runs `svelte-check` on the compiled templates): `ActionResult` and `SubmitFunction` come from `$app/forms` as in SvelteKit 3, `page.url.searchParams` is copied as text, the textarea binds through a function, and the embed field's stored link is `$state`. Found by trying BraceML's unreleased changes. (admin)

## 0.7.1 - 2026-12-14

### Fixed

- Publishing a release runs each item's collection `access.publish` rule for the caller and validates each entry it publishes (fields, relations and custom validators). If any item fails, nothing is published and the answer is `422` with the failing items, which the admin reports. The rule is also checked when an item is added to a release (`403`) and, for every item, when a release is scheduled (`422`), since a scheduled release runs without a caller. (API, admin)

## 0.7.0 - 2026-12-14

### Changed

- Proxy headers and the client address: `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` are trusted only with `trustProxy`, which is now `true` (one proxy hop) or a number of hops, read from the right. A loopback address is no longer trusted by itself, so behind any proxy, TLS included, set `trustProxy`: without it the admin takes an `https` page for plain HTTP, signing in fails with "Cross-site POST form submissions are forbidden" and the session cookie is not secure. The same-origin check of the proxied login compares the scheme and honours `Sec-Fetch-Site`, `brace-cms start` sets adapter-node's address header from `trustProxy`, and the form and login rate limiters are bounded LRU stores that keep a locked key. (API, admin, CLI, schema)

## 0.6.1 - 2026-12-14

### Fixed

- Hardened image uploads and `sharp` variants: enforce a 50-megapixel ceiling on upload (`413`) and in `sharp` (`limitInputPixels`), reject zero/unreadable raster dimensions, extract `cover` crops before resizing to avoid extreme aspect-ratio dimension explosions, cap concurrent variant jobs at 2, and clean up unique `.tmp` files in `finally` without counting them toward `maxCachedVariants`. (API)

### Docs

- `AGENTS.md` has security rules for new read and write paths, request values used as object keys, scoped tokens, outbound requests, proxy headers and limits on what strangers can spend. (repo)
- The roadmap plans three more features after 1.0: cache invalidation (tags and purging for a CDN in front of public collections), feature flags and non-secret settings, and environment checks (declared variables, a boot check, `brace-cms doctor`). Secrets stay out of the database. (roadmap)

### Infrastructure

- Guard tests for the audit's recurring mistakes: `field-access.test.ts` checks that a field with `access.read` reaches an anonymous reader through none of the read paths (list, one, `select`, `where`, `sort` and its cursor, `?q=`, relation depth, versions); `guards.test.ts` fails when a file that is not on the reviewed list makes outbound requests, or when a workspace package has no `check` script. (API)

## 0.6.0 - 2026-12-14

### Changed

- Preview tokens are now scoped to a single `{ collection, id, site, exp }` entry instead of granting global draft reads, `populate` and `treePath` return only published data for related/ancestor entries on preview tokens, `POST /api/:collection/:id/preview` checks entry-level read and update permissions, and `POST /api/preview/rotate` lets admins revoke all active preview tokens by rotating `preview_secret`. Existing 1-hour preview links from earlier versions stop working. (API)

## 0.5.7 - 2026-12-13

### Fixed

- Sorting by a field with `access.read` now returns `400`, `?q=` skips title fields with `access.read`, `?sort=constructor` (and other prototype keys) returns `400` instead of a SQL error, and MCP tools refuse reserved collection sub-route names as entry IDs. (API)

## 0.5.6 - 2026-12-13

### Infrastructure

- Type-check the admin app (`svelte-kit sync && tsc --noEmit`) in `pnpm check`, and fix unnarrowed `ApiResult` checks and SvelteKit 3 `Handle` import in the admin server code. (admin)

## 0.5.5 - 2026-12-12

### Fixed

- File sizes under a kilobyte read "272 bytes" instead of "272 byte", and the second card of the login page (reset and sign-in links) no longer has twice the space at its top. (admin)

## 0.5.4 - 2026-12-12

### Fixed

- Signing in with a provider (Google, Microsoft, GitHub, Apple, OIDC) and linking one on the account page no longer end in a 500 error: SvelteKit 3 refuses to redirect to another site unless told to. (admin)

## 0.5.3 - 2026-12-12

### Fixed

- Saying no to "Delete this visitor?" (or "Turn off two-factor") no longer does it anyway, and saying yes updates the list. (admin)
- "Clear filters" in the audit log resets the Action menu, so the next search is not filtered by the old action. (admin)
- A new field in the content model builder stays open while its name is typed, instead of closing after the first letter. (admin)
- The details of a file in the media library keep the space before the size ("101 bytes · 40 × 30"). (admin)
- Every admin page has one `main` landmark instead of two nested ones. (admin)
- Deleting a form submission returns to the list with its filter and page, and creating an automation says "Saved". (admin)

## 0.5.2 - 2026-12-10

### Docs

- The docs site has a `sitemap.xml`, a canonical link on every page and, for each guide, a description taken from its intro, so search engines index it. The packages' `homepage` is the docs site. (site)

### Infrastructure

- A trial of [TanStack Oracles](https://tanstack.com/blog/introducing-tanstack-oracles) in `apps/api/src/content-lifecycle.oracle.test.ts`: generated sequences of creating, editing, deleting, restoring, reading and listing entries, checked against a small model of what each should answer. It runs with the other tests. (API)

## 0.5.1 - 2026-12-10

### Added

- Leaving an entry with changes that are not saved (typed in the last two seconds, refused by the autosave, or in a new entry) asks whether to save them, leave without saving or keep editing. Closing or reloading the tab shows the browser's own warning. (admin) ([48fe285])
- The same question for the automation editor, the content model builder, the forms that add a webhook, API key, user or redirect, and a file's details in the media library, also when they are closed. (admin) ([aa22f90])

### Changed

- Sign-in, two-factor login, invites, passkeys and sign-in through providers now come from the [brace-auth](https://github.com/pavlovt/brace-auth) library, which other projects can use too. Nothing changes for users, except that an invite keeps its role in a JSON `data` column instead of a `role` column: databases are migrated when the server starts, and an older version can't add invites to a migrated database. (API)

### Fixed

- Adding a comment, scheduling, moving the stage and the other actions on an entry's page no longer replace edits that are not saved yet with the stored ones. If someone else changed the entry meanwhile, the save is refused as before instead of overwriting it. (admin) ([d515a6e])
- Buttons in the lists of webhooks, API keys and redirects (test, turn off, delete, revoke) no longer reset the ticked boxes of the form above, or empty it after a failed save. A new key stays on screen after another one is revoked. (admin)

### Infrastructure

- End-to-end tests of the admin with Playwright, in `apps/admin/e2e`: `pnpm build && pnpm e2e` runs them in Chromium against the built package, with a content model that turns on every part of the admin, a fresh database and a mail server of their own. CI runs them too. (admin)
- Hono 5 and brace-auth 0.1.1, which supports it. Nothing changes for users. (API)
- A `.node-version` file naming Node 24, so fnm and other version managers switch to it in the repo. Older Node lacks the full-text search SQLite module and the server fails to start. (CLI)

## 0.5.0 - 2026-12-07

### Added

- `npm create @brace-cms@latest`: asks for a template (blank, blog or site), example content and extras such as passkeys, Docker files, a bucket for files and sharp, then writes, installs and seeds a project. New package `@brace-cms/create`, released together with `@brace-cms/cms`. (CLI) ([10b1dc9])
- Passkeys for visitors: `visitors.passkeys` (the domain of your site), `/api/visitors/passkeys` and `/passkey/…`, also as the code step of two-factor login. (schema, API) ([1f606b2])
- Two-factor login for visitors: `/api/visitors/two-factor`, and a code step after the password, a sign-in link or a provider. Admins can turn it off for a visitor. (API, admin) ([fc517de])
- A passkey can answer the code step of two-factor login. (API, admin) ([c2bc2f5])
- Link and unlink sign-in providers on the Account page. (admin) ([6811a40])
- Personal data export and deletion for visitors, for the visitor and for admins, in the audit log. (API) ([fd5b474])
- Visitors can sign in through the configured providers: `visitors.providers`. (schema, API) ([923c060])
- Visitor accounts for the people who visit a site: `visitors` in the config, `/api/visitors`, `visitor` in access rules, and a Visitors page in the admin. (schema, API, admin) ([9cca08d])
- Sign in with a passkey: `auth.passkeys`, added on the Account page; needs `@simplewebauthn/server`. (schema, API, admin) ([722fbbe])
- Sign in with Google, Microsoft, GitHub, Apple or an OIDC provider: `auth.providers` and `auth.defaultRole`; needs `oauth4webapi`. (schema, API, admin) ([6757b56])
- Password reset and sign-in links by email, with `url` and `auth.magicLinks` in the config. (schema, API, admin) ([8d494d1])
- Slow requests and slow database statements are logged as warnings. (API) ([08af9fd])
- Published reads have an `ETag` and answer `304`; `cache: { maxAge }` on a public collection sets `Cache-Control: public`. (schema, API) ([0905fca])
- `versions.days` drops old versions. (schema, API) ([308e52d])
- Paging by cursor: `?after=` and `next` on lists, and `?total=0` to skip the count. The typed client has `after`
  and `total: false`; `total` in its result can now be null. (API, client) ([ae967c1])
- `index: true` on a field makes indexes on its value, so `where` filters and sorting don't scan the collection:
  one for drafts and one for published reads. (schema, API) ([81a4e08])
- `database.synchronous` in the config. The default is now `NORMAL`, as SQLite recommends with WAL, and a locked database
  is waited for up to five seconds. (schema, API) ([81a4e08])
- `brace-cms build`: the content model, the API and the admin in one `app.mjs`, and with `--binary` one executable
  (Node's single executable applications). esbuild and postject are optional peer dependencies. (CLI) ([345010a])
- Deployment examples in `examples/docker`: a Dockerfile, Fly.io and Litestream files, with a guide for Docker, Fly.io,
  Railway and Litestream, and a CI job that builds and starts the image. (Infrastructure, docs) ([f3bec8b])
- Media on object storage: `media.storage` for an S3-compatible bucket (S3, R2, B2, MinIO), signed with Signature
  Version 4 and served through brace-cms. The WordPress import writes there too. (API, schema, CLI) ([ff7086c])
- Machine translation of missing localized text with DeepL: `translation.deepl` in the config,
  `POST /api/:collection/:id/translate`, a button in the admin, and a `review` state. (API, admin, schema) ([1ec7318])
- Folders and tags for files in the media library, with filters. (API, admin) ([4e2439e])
- Edit locking in the admin, and `ETag` with `If-Match` so a stale write is refused with `412`. (API, admin) ([48e0b90])
- Comments and tasks on entries, with the open tasks on the dashboard: `/api/:collection/:id/comments`. (API, admin) ([3f3ee68])
- A dashboard with recent changes, entries waiting for review and what is scheduled: `GET /api/dashboard`.
  `dashboard` is a reserved collection slug. (API, admin) ([90c7cf7])
- A brand colour and CSS variables for the admin: `admin` in the config, part of 1.0. (schema, API, admin) ([7a5ecf8])
- Automations, 0.9: `automations` and `automationTargets` in the config, `/api/automations`, a trigger, conditions and
  actions run as a named role, with a test run and a run log. (API, schema) ([f08abf8])
- Admin: an Automations page, and buttons for manual automations on an entry. (admin) ([f08abf8])
- Forms and submissions, 0.8: `forms` in the config, `POST /api/forms/:slug`, and reading, filtering, CSV export
  and deleting under it. Retention per form, `store: false`, and `beforeSubmit`/`afterSubmit` hooks. (API, schema) ([f392bfd])
- Email for forms: `email` in the config, a built-in SMTP client, notifications and a fixed auto-reply. (API, schema) ([f392bfd])
- Spam protection for forms: a honeypot, a rate limit per address, Turnstile or hCaptcha. (API) ([f392bfd])
- The `form.submit` webhook event. (API) ([f392bfd])
- Admin: Forms pages with a filter, CSV export and deleting. (admin) ([f392bfd])
- `brace-cms send-test-email <address>`. (CLI) ([f392bfd])
- Content-type builder, 0.7. `fromSchema()` adds the collections of `cms.schema.json` to the config, and
  `brace-cms dev` restarts on changes and lets admins change that file: `/api/builder`. (schema, API, CLI) ([9d3478a])
- Admin: a Content model page to build collections and fields, under `brace-cms dev`. (admin) ([9d3478a])
- Import from WordPress, part of 0.6: `brace-cms import <export.xml> --from wordpress --map map.json`. (CLI) ([249d8bb])
- MCP server, part of 0.6: `/api/mcp` lets AI assistants read, search, create, update and publish content with an
  API key. (API) ([9aafd29])
- Bulk actions and saved views, part of 0.6: `POST /api/:collection/bulk` and `/api/views`. (API) ([6dd9712])
- Admin: ticking entries for bulk actions, a choice of columns and saved views. (admin) ([6dd9712])
- Trash, part of 0.6. Deleted entries can be restored for 30 days (`trash.days`), and admins can remove them for
  good: `GET /api/trash` and the routes under it. (API, schema) ([25826db])
- Admin: a Trash page. (admin) ([25826db])
- Redirects, part of 0.6. A collection's `path` function (trees have one without it) keeps old paths when published
  ones change; `GET /api/redirects` lists them with the ones made by hand. (API, schema) ([758a331])
- Admin: a Redirects page. (admin) ([758a331])
- Manual order and trees, part of 0.6. `orderable: true` orders a collection by hand, with
  `POST /api/:collection/:id/move`; `tree: true` adds a `parent` relation and a `path` made of slugs. (API, schema) ([d216891])
- Admin: moving entries in the list by drag or arrow keys, and a tree view. (admin) ([d216891])
- SEO fields, part of 0.6. `seoFields()` gives a group with title, description, image, canonical URL and `noindex`.
  (schema) ([9337535])
- Admin: length hints and a search result preview for that group. (admin) ([9337535])
- Tags field, part of 0.6. A list of short strings that can be filtered and searched, with the values in use at
  `GET /api/:collection/tags/:field`. (API, schema) ([747b671])
- Admin: a tag input with suggestions. (admin) ([747b671])
- Embed field and rich text embeds, part of 0.6. A YouTube, Vimeo, Bluesky or Mastodon link is looked up with oEmbed
  on save; `renderRichText` writes the embed code only with `{ embeds: true }`. (API, schema) ([7f532e7])
- Admin: the embed field with a preview, and a rich text toolbar button. (admin) ([7f532e7])
- Field renames, part of 0.6. `renamedFrom` on a field, and `brace-cms rename` moves the stored values after asking;
  the server won't start before. (CLI, API, schema) ([c04bab3])
- Import, export and seeding, part of 0.6. `brace-cms export`, `import` (with `--dry-run`) and `seed` move content as
  JSON; an import with any problem writes nothing. (CLI) ([a180125])
- Outside logins, part of 0.6. `auth.resolveUser` says who a request is from, for a login proxy or the app brace-cms
  is mounted in; `auth.passwordLogin: false` turns off password login. (API, schema) ([e84f4cc])
- Admin: works with an outside login, and passes the browser's headers on to the API. (admin) ([e84f4cc])
- Use as a library, part of 0.6. `createCms` from `brace-cms/server` gives the API and the admin as a Node request
  handler and the API as a Hono app; the command uses it too. (CLI) ([5cb4a39])
- OpenAPI, part of 0.6. `GET /api/openapi.json` describes the entries API and custom endpoints for the collections the
  caller may read. (API) ([e0f623b])
- Realtime, part of 0.6. Server-sent events at `GET /api/:collection/events` and `/api/:collection/:id/events`, with
  the rights, locale and site of reading. (API) ([b177ecc])
- Reverse relations, part of 0.6. `GET /api/:collection/:id/references` lists the entries that point to one, in
  drafts or published copies. `ctx.content.delete` takes `force`. (API, schema) ([594a4e6])
- Admin: a "Used in" list on each entry, and a second question before deleting an entry that is used. (admin)
  ([594a4e6])
- Full-text search, part of 0.6. `?search=` on lists finds the entries with every word of three or more characters,
  anywhere in a word and ignoring case and accents, in text, textarea and rich text, groups, arrays and blocks
  included. It reads the published copy unless `draft=1`, follows `locale` and the site, leaves out fields with a read
  rule, and puts the best matches first unless `sort` is given. A SQLite FTS5 index kept current by triggers and
  rebuilt at startup after the content model changes; the first start builds it. The typed client takes `search`.
  (API, schema) ([80f6115])
- Generated types and a typed client, part of 0.6. `brace-cms types` writes `cms-types.ts` (or `--out`) with an
  interface per collection, `Locale`, `Site` and a `Schema`. `createClient<Schema>()` from `brace-cms/client` reads
  entries with `list` and `get`: `where` is checked by field type as the API checks it, results are typed by
  `depth`, `select` and `draft`, a missing entry is `null` and other failures throw `CmsError`. It only uses
  `fetch`, for browsers and servers, and only reads. (CLI, schema) ([a628a91])
- Declared permissions, part of 0.6. `modules` in the config groups hooks and endpoints with what they need
  (`content:read`, `content:write`, `content:publish`, `media:read`, `network` with `allowedHosts`), and their `ctx`
  does only that. It is not a sandbox. `GET /api/modules` lists them for admins. (API, schema) ([af0cb7f])
- Admin: a Modules page under Settings with each module's permissions, hooks and endpoints. (admin) ([af0cb7f])
- Hooks and custom endpoints, part of 0.6. A collection's `hooks` (`beforeChange`, `afterChange`, `afterDelete`) run
  for every change to its entries, scheduled publishing and releases included. A `before` hook can change the data or
  cancel with a reason (`422`); an `after` hook that fails undoes the change unless it says `onError: 'continue'`. Each
  has a `priority` and a `timeout`, and gets a `ctx` that reads and writes content through the API. `endpoints` adds
  routes under `/api`. New answers: `422` `cancelled`, `500` `hook_failed`, `409` `conflict`. A guide covers both.
  (API, schema) ([a5928d9])
- Admin: why server code stopped a change is shown, in English, Bulgarian and Arabic. (admin) ([a5928d9])
- `cors: { origins: [...] }` in the config lets pages on those origins call `/api` and read `/uploads`, preflight
  requests included, without credentials. Only the same origin may without it. Part of 0.6. (API, schema) ([0a442d3])
- Filtering, the first part of 0.6: `?where[field][op]=value` on lists, with `eq`, `ne`, `in`, `nin`, `lt`, `lte`, `gt`,
  `gte`, `contains` and `exists` by field type, on `id` and the dates too. Filters read the published copy unless
  `draft=1`, follow `locale`, `fallback` and the site, and refuse fields with a read rule. `select=title,slug` returns
  only those fields, and `depth` goes up to 3. (API) ([da6fe0b])
- Two-factor login, the seventh and last part of 0.5. A user can add a 6-digit code from an authenticator app (TOTP,
  RFC 6238, on `node:crypto`) after their password, with 10 single-use backup codes. Codes count toward the login
  limit, work once each, and a reset link still asks for one. An admin can require it of everyone and reset it for
  another user. New: `POST /api/auth/login/code`, `/api/auth/two-factor` and its `setup`, `enable`, `backup-codes`
  and `disable`, `PUT /api/users/two-factor`, `DELETE /api/users/:id/two-factor`, and four `users` columns. The QR
  code is drawn by the API's own encoder, so there is no new dependency. (API) ([07669a5])
- Admin: an Account page to set up two-factor login, the code step at login, and on Users a "Two-factor" column,
  a reset button and the switch that requires it. (admin) ([07669a5])
- `brace-cms reset-two-factor <email>` turns it off for a user who is locked out. (CLI) ([07669a5])
- Multi-site, the sixth part of 0.5. `sites: [{ name, label?, domains?, locales? }]` in the config; the first site is the
  default. Collections are per site unless `shared: true`. The API picks the site from `?site=`, then from the request's
  host (`X-Forwarded-Host` only with `trustProxy`), then the default; an unknown `?site=` is a 400. Entries get a `site`
  column and every list uses indexes that start with it. Slugs and unique fields are unique within a site, an entry of
  another site is a 404, a per-site entry can relate to entries of its own site or shared ones, and a per-site singleton's
  id is `<slug>:<site>`. A site can limit its `locales`; a role can limit its `sites` (and then has no releases).
  Media is per site or shared (`media.site`, `shared` on upload and `PATCH`). Webhook payloads get the
  `site`, `preview` gets `{ site }`, and there are `GET /api/sites` and `sites` in `/api/auth/me`. When `sites` is added,
  existing entries move to the first site and singletons are renamed; the server refuses to start if a removed site still
  has entries or files, or a collection becomes shared while several sites have entries. `sites` is a reserved collection
  slug. (API, schema) ([fd7b2dd])
- Admin: a site switcher in the header (with two or more sites; a POST to `/site` sets a `brace_site` cookie), a "Shared"
  badge on shared collections and files, and a "Share with all sites" option for uploads and files. (admin) ([fd7b2dd])
- Localisation, the fifth part of 0.5. `localization: { locales, defaultLocale? }` in the config and `localized: true`
  on a top-level field store a value per locale in the entry JSON, in drafts, published copies and versions. Without
  `?locale` the API returns the default locale's value as before; `?locale=bg&fallback=en` reads one locale,
  `locale=all` the stored maps, and a write with `?locale=bg` changes only that locale (`locale=all` takes maps). `required`
  means the default locale has a value. Slugs and unique fields are unique per locale, through one index each. A field
  that becomes localized has its stored values wrapped when the server starts, and one that stops being localized
  gets its default locale's value back, or the server refuses to start if other locales would be lost. `GET /api/locales`
  and `GET /api/:collection/:id/translations` (missing and out-of-date locales, from a new `entries.locale_changes`
  column). Search, sorting, `depth=1` relations, preview links and the audit log (`title.bg`) follow the locale.
  `locales` is a reserved collection slug. (API, schema) ([6d1757a])
- Admin: locale tabs above the entry form, each with its translation status and an error mark; localized fields
  show the chosen locale's value and run right to left for Arabic and the like. Live preview and the preview link
  use the locale being edited, and `onPreview` gets it as `locale`. (admin) ([6d1757a])

### Changed

- New projects from `npm create @brace-cms` have one `pages` collection with a body and optional blocks, instead of `pages` and `landing-pages`. The example content has pages of both kinds, and the `blank` template gets blocks too. Existing projects are not changed. (CLI) ([9dd71eb])
- Adding a passkey, for a user or a visitor, asks for the account's password again (or a session started in the last 10 minutes, for an account with none), and a password reset removes the account's passkeys. `POST /api/auth/passkeys` takes `password`. (API, admin)
- The npm package is now `@brace-cms/cms`, in the `@brace-cms` organization: import from `@brace-cms/cms`, `@brace-cms/cms/client` and `@brace-cms/cms/server`. The `brace-cms` command keeps its name. (CLI, docs) ([544967a])
- `brace-cms import` checks the whole file before it takes the write lock, so the lock is held only while writing. (CLI) ([2e3b692])
- The admin calls the API in process when `brace-cms` serves both, not over HTTP on the same port. (CLI, admin) ([e5f406c])
- Finding what points to an entry reads a table of references kept on save, not every entry's JSON: 5 ms instead of 39 ms at 100,000 entries. (API) ([c70fe6a])
- `depth` looks related entries up in one query per collection and level, not one per id. (API) ([12edd4f])
- A slow-request warning names the slowest statement the request ran. (API) ([d1dc993])
- `visitors` is a reserved collection slug. (schema) ([9cca08d])
- Clearing out old trash, audit rows, versions and automation runs, and bulk actions, give other requests a turn. (API) ([08af9fd])
- Versions made by publishing are no longer dropped by `versions.max`, and don't count toward it. (API) ([308e52d])
- `automations` is a reserved collection slug, and webhook deliveries can have an address of their own. (schema, API) ([f08abf8])
- Deleting an entry now moves it to the trash instead of removing it and its history at once. (API, admin) ([25826db])
- `redirects`, `trash`, `views` and `mcp` are reserved collection slugs. (schema)
- `builder` is a reserved collection slug. (schema) ([9d3478a])
- `forms` is a reserved collection slug, and roles have a `forms` permission: admins and editors have it. (schema) ([f392bfd])
- `DELETE` on an entry that others point to answers `409` `referenced` unless `?force=1`. (API) ([594a4e6])
- `modules` is a reserved collection slug. (schema) ([af0cb7f])
- `depth` must be 0 to 3, so other values are a 400; `depth=2` and `3` used to be ignored. (API) ([da6fe0b])
- `account` is a reserved collection slug. (schema) ([07669a5])

### Fixed

- `npm create @brace-cms` on Windows makes the first git commit, and no longer prints a Node deprecation warning. (CLI) ([eb7659e])
- New projects with the `images` extra get sharp 0.35.6 or later, which `npm audit` does not report. (CLI) ([eb7659e])
- Found in a review of the login code: a visitor's good logins counted toward the limit on bad ones, and an account made with someone else's email kept its password when the owner proved the email another way. (API) ([2f3c452])
- Public lists read only the published entries through a new partial index on `(collection, published_at, id)`,
  and the check for a taken slug writes the field name into its SQL so it uses the unique index. Both read the whole
  collection before: with 100,000 posts the list took about 758 ms and the slug check 567 ms; they now use an index.
  A test checks each query's plan. (API) ([e43fa2d])

### Docs

- Getting started begins with `npm create @brace-cms@latest`; the by-hand steps stay for adding brace-cms to an existing project. (guide)
- A guide to the security of sign-in, with what the review of the login code checked. (API) ([2f3c452])
- A guide to visitor accounts. (API) ([9cca08d])
- A guide to performance, with `pnpm bench` for timing the common requests at 1,000 to 100,000 entries. (API) ([94a9546])
- A guide to automations, and the roadmap marks 0.9 as done. ([f08abf8])
- A guide to forms, and the roadmap marks 0.8 as done. ([f392bfd])
- A guide to the content-type builder, and the roadmap marks 0.7 as done. ([9d3478a])
- The roadmap marks 0.6 as done. ([249d8bb])
- A guide to the generated types and the typed client. (docs) ([a628a91])
- The API and access guides cover filtering, `select` and `depth`. (docs) ([da6fe0b])
- The access, API and deployment guides cover two-factor login, the comparison has a row for it, and ROADMAP marks
  0.5 as done. (docs) ([07669a5])
- The comparison adds EmDash, Cloudflare's Astro CMS, with what we might take from its sandboxed plugins. (docs)
- ROADMAP adds EmDash to the CMSs we take from. For 0.6 it adds hook priority, timeouts and error policy, and
  permissions that hooks and endpoints declare, and embed, tags and SEO fields. A new 0.8 phase adds forms. (docs)
- ROADMAP adds two-factor login with an authenticator app to 0.5, and outside logins (`auth.resolveUser`, for an
  app or login proxy that signs people in) to 0.6. After 1.0, magic links, password reset, social and OIDC sign-in
  (through `oauth4webapi`), passkeys and site visitor accounts would be built in, with SAML left to outside logins. The
  comparison's single sign-on row says when. (docs)
- ROADMAP adds a shop plugin after 1.0: a `money` field in core, products with variants and stock, Stripe's hosted
  checkout, and orders created from Stripe's webhook, with tax and shipping left to Stripe. (docs)
- ROADMAP starts 0.5 with two fixes a benchmark found: an index for published lists and slug checks that use the
  unique index, since both read the whole collection now. After 1.0, a performance phase adds a benchmark in the repo,
  indexes from the config, paging by cursor, batched relation lookups, cheaper writes, HTTP caching and keeping
  long jobs from blocking other requests. (docs)
- ROADMAP adds a 0.9 phase for automations, taken from Directus Flows and Drupal's Rules: a trigger, conditions in
  the 0.6 filter syntax and a list of actions (email, webhook, set fields, publish), set up in the config or the
  admin, run after the change with loop protection, an allow-list of hosts and a test run. The comparison adds a row
  for it. (docs)
- ROADMAP adds to 0.6 redirects kept when a slug changes, manual order and trees, a trash, bulk actions and saved
  views, CORS settings, an MCP server and import from WordPress. To 1.0 it adds edit locking, media folders and tags,
  machine translation through DeepL and media on S3-compatible storage. After 1.0, personal data export and deletion
  for site visitors. (docs)

### Infrastructure

- CI scaffolds a project with `@brace-cms/create`, installs the packed package, seeds it and reads it back over the API.
- `pnpm bench` checks the query plan of every statement and fails on a full scan or an unindexed sort. (API) ([4d2d66e])
- CI also starts the packed package through `brace-cms/server`. (CLI) ([5cb4a39])
- CI runs `brace-cms types` and imports `brace-cms/client` from the packed package. (CLI) ([a628a91])
- The admin and the documentation site use BraceML 0.7.0 (`@braceml/svelte`). (admin, site) ([42ba019])

## 0.4.6 - 2026-11-30

The audit log, the fourth part of 0.5.

### Added

- Audit log: every change, with who made it (a user, an API key, or the server for schedules and releases), when,
  the action, what it touched, details such as the fields that changed, and the client's address and user agent.
  Logins, failed logins and logouts too; reading isn't logged. A run of autosaves is one row. An `audit_log`
  table. (API)
- `GET /api/audit` for admins, filtered by `collection`, `entry`, `actor`, `action`, `from` and `to`. (API)
- `audit: { days }` (default 365) and `trustProxy` in the config. `X-Forwarded-For` is trusted from a loopback
  address, as the admin sends it, or from anywhere with `trustProxy`. (schema, API)
- Admin: an Audit log page under Settings with filters, and an Activity link in the editor for admins. The admin
  forwards the browser's address and user agent to the API. (admin)

### Changed

- `audit` is a reserved collection slug. (schema)

### Docs

- The access guide explains the audit log, the deployment guide `trustProxy`, and the API reference
  `/api/audit`. The comparison marks the audit log as shipped. (docs)

## 0.4.5 - 2026-11-30

The review workflow, the third part of 0.5.

### Added

- Review workflow: `workflow: { stages: [{ name, label, roles }], publishAt }` on a collection. Entries start at the
  first stage, can be published only at `publishAt` (default: the last stage), and go back to the first stage when
  they are. `roles` lists who may move entries into a stage; admins always may, and API keys only into stages
  without `roles`. (schema, API) ([a7037c9])
- `POST /api/:collection/:id/stage`, a `stage` filter for `?draft=1` lists, `stages` in `/access`, drafts with
  `stage`, and the `entry.stage` webhook event. An `entries.stage` column. (API) ([a7037c9])
- Publishing, `?publish=1`, scheduling a publish and adding a publish to a release refuse an entry that isn't at
  the publish stage, with `409 { error: 'stage', stage }`. A scheduled publish skips such an entry; Publish now on
  a release refuses and lists them; a scheduled release publishes the rest and marks them skipped, in a new
  `release_items.skipped` column. (API) ([a7037c9])
- Admin: the editor shows the stage, moves the entry, and disables Publish with a hint until the entry is at the
  publish stage. Lists of a collection with a workflow have a Stage column and a stage filter; release pages mark
  entries not approved yet, and ones skipped; webhooks can listen for `entry.stage`. (admin) ([a7037c9])

### Changed

- `stage` is a reserved field name. (schema) ([a7037c9])

### Docs

- The publishing guide explains the review workflow; the API reference and the webhooks guide list the new route,
  query and event. The comparison marks the review workflow as shipped. (docs) ([a7037c9])

## 0.4.4 - 2026-11-30

Access rules per collection and per field, the second part of 0.5.

### Added

- Access rules on collections: `access.read` can be a function as well as `'public'`, and `create`, `update`,
  `delete` and `publish` are functions too. They get `{ user, key }` plus `data` or `doc`, may be async, run for
  users, API keys and anonymous requests, and only narrow what the role or key allows. Preview tokens skip
  them. (schema, API) ([e2fee0b])
- Access rules on top-level fields: `access: { read, update }`. A field the caller can't read is left out of
  lists, entries, drafts, versions and `depth=1`; values sent for a field it can't change are ignored, and a
  restore keeps its current value. (schema, API) ([e2fee0b])
- `GET /api/:collection/:id/access` and `GET /api/:collection/access`: what the caller may do with an entry, and
  each field's `read` and `update`. (API) ([e2fee0b])
- Admin: the editor asks `/access`, hides fields the caller can't read, disables ones it can't change, and hides
  Save, Publish and Restore when the rules refuse them; New follows the `create` rule. (admin) ([e2fee0b])

### Changed

- Admin: the note on an entry that can't be changed says "You can view this entry…", since a rule can be the
  reason as well as the role. (admin) ([e2fee0b])

### Docs

- The access guide has a section on access rules and field rules, and the API reference lists `/access`. The
  comparison marks field-level permissions as shipped. (docs) ([e2fee0b])

## 0.4.3 - 2026-11-30

Users and roles, the first part of 0.5.

### Added

- Roles: `admin` (everything), `editor` (all content, releases and media, but not users, keys, webhooks or
  backups) and `author` (reads all content, creates entries, edits its own and deletes them while unpublished; no
  publishing, schedules or releases). (API, schema) ([73f95a8])
- `roles` in the config for roles of your own, with `read`, `create`, `update`, `delete` and `publish` per
  collection and `media`; `defineConfig` checks them. Releases and `GET /api/schedules` need `publish` on every
  collection. (schema, API) ([73f95a8])
- Invites and password resets: one-use links that last 7 days, stored as a hash in an `invites` table. A reset ends
  the user's other sessions. API: `/api/users` (admins only) and `/api/auth/invite/:token`. (API) ([73f95a8])
- `/api/auth/me` returns the user's `role` and `permissions`. (API) ([73f95a8])
- Drafts carry `createdBy`, from a new `entries.created_by` column. (API) ([73f95a8])
- Admin: a Users page (invite, change a role, reset a password, remove, revoke a link) and an invite page for
  choosing a password. Pages, buttons and the history's Restore are hidden when the role can't use them, and an
  entry the role can't change opens read-only. (admin) ([73f95a8])

### Changed

- Users from before become admins, and entries from before belong to no one, so authors can't edit them. (API) ([73f95a8])
- API keys, webhooks and backups are for admins only; they were for any logged-in user. (API) ([73f95a8])
- `users` and `invite` are reserved collection slugs, and `createdBy` a reserved field name. (schema) ([73f95a8])

### Docs

- The access guide explains users, invites and roles, and the API reference lists `/api/users` and the invite
  routes. The comparison marks roles as shipped. (docs) ([73f95a8])

### Infrastructure

- The admin and the documentation site use BraceML 0.5.0 (`@braceml/svelte`). (admin, site) ([9c67fdb])

### Fixed

- Admin: the label of a required array or blocks field keeps its space before the `*`, which BraceML 0.5.0 no
  longer adds between a text and the next node. (admin) ([9c67fdb])

## 0.4.0 - 2026-11-28

Completes the 0.4 milestone, "Publishing workflow": version history, autosave, webhooks, scheduling, releases and
preview.

### Added

- Preview links: `preview: (doc) => url` on a collection, run only on the server; the admin only learns that a
  collection has a preview. ([3528358])
- `POST …/preview` gives the URL with a signed token (`bp_<expiry>.<hmac>`, its secret kept in a `settings` table)
  that reads drafts of any collection for an hour and nothing else. ([3528358])
- `onPreview(adminOrigin, callback)` and `previewToken()` in `brace-cms`, for sites. `onPreview` ignores other
  origins and asks for the current entry when it loads. ([3528358])
- Admin: Preview opens the link in a new tab, and Live preview shows the site beside the form and posts every change
  to the site's origin only. ([3528358])

### Changed

- Admin: the schedule and releases box moves below the form. ([3528358])

### Docs

- ROADMAP marks 0.4 done, and the comparison shows its features as shipped. ([3528358])

## 0.3.5 - 2026-11-28

### Added

- Releases: a release groups one publish or unpublish per entry and is published in one SQLite transaction, each
  draft as it is then, skipping entries deleted since. `releases` and `release_items` tables. ([5d83abc])
- A release can have a time, and the scheduler watches release times too. ([5d83abc])
- Publishing a release fires each entry's webhook and `release.publish`, and the history says "Release: <name>". A
  published release stays as a read-only record. ([5d83abc])
- API: `/api/releases`, for users. ([5d83abc])
- Admin: Releases pages (create, items, publish now with a confirmation, schedule, delete) and "Add to release" in
  the editor. ([5d83abc])

### Changed

- `releases` is a reserved slug. ([5d83abc])

## 0.3.4 - 2026-11-28

### Added

- Scheduled publish and unpublish. A `schedules` table holds at most one pending publish and one pending
  unpublish per entry. A timer set for the next item runs it on time, and items missed while the server was
  down run at startup. ([4a3e0d4])
- A scheduled publish goes through the same publish as a click: the webhook fires and the history says
  "Scheduled by <who>". ([4a3e0d4])
- API: `/schedule` on entries and singletons, for writers, and `/api/schedules` for everything pending.
  ([4a3e0d4])
- Admin: a Schedule box in the editor with the pending items and Cancel. The browser turns the local time
  into UTC. ([4a3e0d4])

### Changed

- `schedules` is a reserved slug. ([4a3e0d4])

## 0.3.3 - 2026-11-28

### Added

- Webhooks for the `entry.publish`, `entry.unpublish` and `entry.delete` events, and a ping. `webhooks`,
  `deliveries` and `attempts` tables. ([5dd329b])
- Each call is a signed POST (`X-Brace-Signature`, a SHA-256 HMAC of the body) with a 10 s timeout, retried
  after 1 min, 5 min, 30 min and 2 h, then marked failed. A timer that doesn't keep Node alive picks up due
  retries, also after a restart. ([5dd329b])
- API: `/api/webhooks` to manage webhooks, send a test, read deliveries and resend, for sessions only.
  ([5dd329b])
- Admin: a Webhooks page with the secret, an on/off switch, Send a test, and a delivery log with every try
  and Resend. ([5dd329b])

### Changed

- `webhooks` is a reserved slug. ([5dd329b])

## 0.3.2 - 2026-11-28

### Added

- Autosave. `PATCH …?autosave=1` saves the draft like any save, never publishes, and marks its version as an
  autosave. Autosaves by the same person within 10 minutes replace each other's version. ([ff48bd8])
- Admin: the editor saves an existing entry two seconds after the last change, through an admin route that
  cleans the entry as Save does. It says "Saving…", "Draft saved <time>" or why it couldn't save, and the
  status badge updates without reloading the page. ([ff48bd8])

## 0.3.1 - 2026-11-28

### Added

- Version history. A `versions` table keeps a copy of the entry on every save, publish and restore, with who
  made it. The newest `versions.max` (100) per entry are kept, and deleting an entry deletes its history.
  ([047f0fb])
- API: `/versions` endpoints list, read and restore versions, for writers only. Restoring re-checks the copy
  against the current config and doesn't publish it. ([047f0fb])
- Admin: a History panel in the editor with a word-level diff (a small LCS diff, no library) of what
  restoring would change. ([047f0fb])

### Docs

- ROADMAP: the review workflow moves to 0.5, because who may move an entry between stages depends on roles.
  Drafts stay checked on every save in 0.4, so any draft can be published, previewed or released.
  ([4676943])
- ROADMAP: a documentation site milestone after 0.4, at pavlovt.github.io/brace-cms/, built like the BraceML
  playground, with guides, reference, a tour of the admin and llms.txt. It moves here from 1.0. ([d520eec])

## 0.3.0 - 2026-11-28

Completes the 0.3 milestone, "Richer content".

### Added

- `blocks` fields: an ordered list of typed blocks, each stored as `{ id, blockType, ...fields }` and
  validated with Valibot's `variant` on `blockType`. Block types are checked in the config and may nest.
  ([020f82a])
- `rowFields()` gives an array row's or a block's fields, so row ids, custom validators, relations and
  `depth=1` reach inside blocks. ([020f82a])
- Admin: arrays and blocks share one list with "Add <block>" buttons, arrow buttons, and drag and drop by a
  handle with `animate:flip`. Each list keeps its own drag, so nested lists don't move their parents.
  ([020f82a])

### Docs

- ROADMAP marks 0.3 done, and the comparison shows its features as shipped. ([020f82a])

## 0.2.6 - 2026-11-28

### Added

- `richText` fields, stored as a document tree in Tiptap's shape. The API keeps only known nodes, marks and
  attributes, refuses unsafe links and treats a document without text as empty. ([6d3e533])
- `renderRichText()`, which writes escaped HTML of those elements only, and `richTextToText()`, which gives
  the plain words, both exported by `brace-cms`. ([6d3e533])
- Admin: a Tiptap editor (bundled) with a toolbar that shows the active styles. Its buttons don't take focus,
  so a style applies where the cursor is. ([6d3e533])

### Docs

- BUGS.md: BraceML had no `{@attach}` yet, so the editor mounts with an action; that and the dotted-component
  workaround are recorded. ([6d3e533])

## 0.2.5 - 2026-11-28

### Added

- Resized images: `?w=`, `?h=`, `?fit=` and `?format=` on `/uploads/…` give a resized copy of a JPEG, PNG,
  WebP or AVIF image. With both sizes, the crop keeps the focal point in frame as far as the image allows.
  ([cb48101])
- sharp is loaded from your project only when it is installed. Without it the original is sent and a warning
  is printed once. ([cb48101])
- Copies are written aside and renamed into the file's variants folder, at most 30 per file. Sizes are whole
  pixels up to 4000. The size and EXIF orientation come from sharp, so sideways photos crop correctly.
  ([cb48101])
- Admin: thumbnails ask for `?w=400`. ([cb48101])

## 0.2.4 - 2026-11-28

### Added

- A media library: a `media` table and files in `uploads/<id>/<filename>` next to the database. The type,
  size and image size are read from the bytes for PNG, JPEG, GIF, WebP and SVG, and a fake image is refused.
  ([deda824])
- API: `/api/media` to list, upload, change alt text and focal point, and delete. Anyone can read; writers
  (`media` in a key's collections) can write. ([deda824])
- `/uploads/:id/:filename` serves files: images, video and audio inline under a sandbox CSP, everything else
  as a download, all with `nosniff`. ([deda824])
- `upload` fields (one or many, with `mimeTypes`) check that the files exist, match the types and that
  images have alt text. `depth=1` fills them in. ([deda824])
- `media.maxSize` in the config, 20 MB by default. ([deda824])
- Admin: a Media page with drag-and-drop upload, a side panel for alt text, focal point, address and
  deleting, and a picker for upload fields. Uploads pass through an admin route that adds the session token,
  and the CLI raises `BODY_SIZE_LIMIT` to match. ([deda824])

### Changed

- `media` and `uploads` are reserved slugs. ([deda824])

## 0.2.3 - 2026-11-28

### Added

- Singletons: `single: true` on a collection gives it one entry, stored with the slug as its id. `GET` and
  `PATCH /api/<slug>` read it and create or change it, and `/api/<slug>/publish` and `/unpublish` work as
  for other entries. ([6dc30b1])
- The item paths of a singleton answer 404, and relations can't point to one. ([6dc30b1])
- Admin: a singleton opens straight in the editor at `/<slug>/edit`, and the dashboard says "One entry".
  ([6dc30b1])

## 0.2.2 - 2026-11-28

### Added

- `group` fields (an object of fields) and `array` fields (rows of fields, each with an id filled in when
  missing). Both nest to any depth. ([05209e3])
- `condition: { field, equals | in }`, or `{ field }` for "has a value", shows a field only when a sibling
  field matches. A required field counts only while its condition holds, and its error arrives with the
  others. ([05209e3])
- Relations, `depth=1` and custom validators work at any depth, and errors are keyed by path, like
  `links.0.url`. ([05209e3])
- Admin: groups and arrays in the form, with rows that can be added, removed and moved. Hidden conditional
  fields aren't rendered, and relation options are loaded per target collection. ([05209e3])

### Changed

- An empty required value says "Required", and a bad URL gets one message instead of two. ([05209e3])

## 0.2.1 - 2026-11-28

### Added

- Field types `slug`, `email`, `url` (http and https only), `json`, `color` and `datetime` (stored in UTC,
  shown in local time). ([3026832])
- An empty slug is filled from its source field on save, with `-2`, `-3` while taken. Existing slugs never
  change on their own. `slugify()` writes Bulgarian in Latin letters and keeps other scripts. ([3026832])
- `unique: true` on a field becomes a partial SQLite index on the JSON value, created and dropped at startup
  to match the config. A clash is a 400 on that field. ([3026832])
- `validate(value, doc)` in the config, run on the server. ([3026832])

### Changed

- `publishedAt` is a reserved field name. ([3026832])
- Admin: the edit form keeps the entry as one object and sends it as JSON. A JSON field that doesn't parse
  stops the save. ([3026832])

## 0.2.0 - 2026-11-28

Completes the 0.2 milestone, "Safe to deploy": login, API keys, public collections, drafts and publishing,
and backups.

### Added

- Backups: `backup()` copies the database with `VACUUM INTO`, consistent while the server writes, and refuses
  to overwrite a file. ([d769d06])
- `brace-cms backup [file]`, which writes to `backups/` next to the database by default. ([d769d06])
- API: `/api/backups` to make, list and download backups, for sessions only. Names are checked so a download
  can't leave the folder. ([d769d06])
- Admin: a Backups page. Downloads go through the admin's own route, because the browser holds a cookie, not
  the API token. ([d769d06])

### Docs

- ROADMAP marks 0.2 done, and the comparison shows its features as shipped. ([d769d06])

## 0.1.3 - 2026-11-28

### Added

- Drafts and publishing. An entry keeps its latest saved version and, separately, the live one. Reads return
  published entries; `?draft=1` returns drafts with a status (draft, published, changed) and needs a session
  or a read-write key. ([ccffdb7])
- `POST /api/:collection/:id/publish` and `/unpublish`, and `?publish=1` on create and update. Relations are
  filled in from the same view, so a published entry never shows a draft. ([ccffdb7])
- Admin: the status in the list and the editor, Publish and Unpublish buttons, and Enter saves a draft.
  ([ccffdb7])

### Changed

- Existing databases are migrated with every entry published, since 0.1.x had no drafts. ([ccffdb7])

### Infrastructure

- The CI smoke test publishes the entry it creates, and checks that the session token it reads isn't empty.
  ([ccffdb7])

## 0.1.2 - 2026-11-28

### Added

- API keys with read or write access, optionally limited to some collections. Only a SHA-256 hash and a short
  prefix are stored. `/api/keys` lists, creates and revokes keys, for sessions only. ([530d860])
- `access: { read: 'public' }` on a collection lets anyone read it. Without a token the API answers 401, and
  403 when the token doesn't allow the request. ([530d860])
- `depth=1` leaves relations the caller can't read as ids. ([530d860])
- Admin: an API keys page that shows a new key once. ([530d860])

### Changed

- The collection slugs `auth`, `keys`, `login`, `setup` and `backups` are reserved, since the API or the
  admin use those paths. ([530d860])

## 0.1.1 - 2026-11-28

### Added

- Admin users and login. Passwords are hashed with scrypt, and session tokens are stored as SHA-256 hashes.
  ([8227075])
- `/api/auth`: status, setup (only while there are no users), login, logout and me. ([8227075])
- Admin: `/setup` and `/login` pages, an http-only session cookie, the token forwarded to the API, and a
  logout button. The first visit to the admin creates the first admin account. ([8227075])

### Changed

- Every `/api` route except `/api/auth/*` needs a session token (`Authorization: Bearer <token>`). After 5
  failed logins, an email is locked for 15 minutes. ([8227075])

### Infrastructure

- The CI smoke test creates the first admin before calling the API. ([8227075])

### Docs

- ROADMAP.md: releases 0.2 to 1.0, each feature with the CMS it comes from, what is not planned and why, and
  the BraceML patterns each phase exercises. Multi-site is planned for 0.5. ([b60da1b], [1bcedb9])
- `docs/comparison.md`: brace-cms against Payload, Strapi, Contentful, SveltyCMS, PocketBase, Directus and
  Sanity. ([b60da1b])

## 0.1.0 - 2026-11-28

The first version, published to npm.

### Added

- `packages/schema`: `defineConfig`, the field types and validation with Valibot. ([2c179e5])
- `apps/api`: a Hono REST API for every collection, on SQLite (`node:sqlite`), with paging, sorting, title
  search and relation population. ([2c179e5])
- `apps/admin`: a SvelteKit admin with templates in BraceML, Tailwind v4, shadcn-svelte and Paraglide
  (English, Bulgarian and Arabic). ([2c179e5])
- `cms.config.ts` with sample posts and authors collections. ([2c179e5])
- The `brace-cms` npm package, which bundles the schema and the API and ships the built admin. Its
  `brace-cms` command serves the API at `/api` and the admin on one port, and loads `cms.config.ts` with
  Node's type stripping. ([1c8b649])

### Fixed

- The admin calls the API with the global `fetch`, because `event.fetch` routed same-origin calls to the admin
  itself when both share a port. ([1c8b649])
- The CLI takes the admin's origin from the `Host` and `X-Forwarded-Proto` headers, so form actions pass
  SvelteKit's origin check on plain http. ([1c8b649])

### Infrastructure

- The admin uses `@braceml/svelte` from npm instead of a local link. ([1c8b649])
- A release workflow copied from braceml: a Version Packages PR from Changesets, then pack and publish with
  npm trusted publishing (no token), git tags and GitHub releases. Only `brace-cms` is versioned; the
  workspace packages are private. ([97dea49])
- CI runs the type check, the tests and the build, then installs the packed tarball in an empty project and
  checks that the API and the admin answer. ([97dea49])

[a57c6f7]: https://github.com/pavlovt/brace-cms/commit/a57c6f7
[b2c69a2]: https://github.com/pavlovt/brace-cms/commit/b2c69a2
[aa22f90]: https://github.com/pavlovt/brace-cms/commit/aa22f90
[d515a6e]: https://github.com/pavlovt/brace-cms/commit/d515a6e
[48fe285]: https://github.com/pavlovt/brace-cms/commit/48fe285
[9dd71eb]: https://github.com/pavlovt/brace-cms/commit/9dd71eb
[eb7659e]: https://github.com/pavlovt/brace-cms/commit/eb7659e
[10b1dc9]: https://github.com/pavlovt/brace-cms/commit/10b1dc9
[2c179e5]: https://github.com/pavlovt/brace-cms/commit/2c179e5
[1c8b649]: https://github.com/pavlovt/brace-cms/commit/1c8b649
[97dea49]: https://github.com/pavlovt/brace-cms/commit/97dea49
[b60da1b]: https://github.com/pavlovt/brace-cms/commit/b60da1b
[1bcedb9]: https://github.com/pavlovt/brace-cms/commit/1bcedb9
[8227075]: https://github.com/pavlovt/brace-cms/commit/8227075
[530d860]: https://github.com/pavlovt/brace-cms/commit/530d860
[ccffdb7]: https://github.com/pavlovt/brace-cms/commit/ccffdb7
[d769d06]: https://github.com/pavlovt/brace-cms/commit/d769d06
[3026832]: https://github.com/pavlovt/brace-cms/commit/3026832
[05209e3]: https://github.com/pavlovt/brace-cms/commit/05209e3
[6dc30b1]: https://github.com/pavlovt/brace-cms/commit/6dc30b1
[deda824]: https://github.com/pavlovt/brace-cms/commit/deda824
[cb48101]: https://github.com/pavlovt/brace-cms/commit/cb48101
[6d3e533]: https://github.com/pavlovt/brace-cms/commit/6d3e533
[020f82a]: https://github.com/pavlovt/brace-cms/commit/020f82a
[4676943]: https://github.com/pavlovt/brace-cms/commit/4676943
[d520eec]: https://github.com/pavlovt/brace-cms/commit/d520eec
[047f0fb]: https://github.com/pavlovt/brace-cms/commit/047f0fb
[ff48bd8]: https://github.com/pavlovt/brace-cms/commit/ff48bd8
[5dd329b]: https://github.com/pavlovt/brace-cms/commit/5dd329b
[4a3e0d4]: https://github.com/pavlovt/brace-cms/commit/4a3e0d4
[5d83abc]: https://github.com/pavlovt/brace-cms/commit/5d83abc
[3528358]: https://github.com/pavlovt/brace-cms/commit/3528358
[9c67fdb]: https://github.com/pavlovt/brace-cms/commit/9c67fdb
[73f95a8]: https://github.com/pavlovt/brace-cms/commit/73f95a8
[e2fee0b]: https://github.com/pavlovt/brace-cms/commit/e2fee0b
[a7037c9]: https://github.com/pavlovt/brace-cms/commit/a7037c9
[fd7b2dd]: https://github.com/pavlovt/brace-cms/commit/fd7b2dd
[6d1757a]: https://github.com/pavlovt/brace-cms/commit/6d1757a
[e43fa2d]: https://github.com/pavlovt/brace-cms/commit/e43fa2d
[42ba019]: https://github.com/pavlovt/brace-cms/commit/42ba019
[07669a5]: https://github.com/pavlovt/brace-cms/commit/07669a5
[da6fe0b]: https://github.com/pavlovt/brace-cms/commit/da6fe0b
[0a442d3]: https://github.com/pavlovt/brace-cms/commit/0a442d3
[a5928d9]: https://github.com/pavlovt/brace-cms/commit/a5928d9
[af0cb7f]: https://github.com/pavlovt/brace-cms/commit/af0cb7f
[a628a91]: https://github.com/pavlovt/brace-cms/commit/a628a91
[80f6115]: https://github.com/pavlovt/brace-cms/commit/80f6115
[594a4e6]: https://github.com/pavlovt/brace-cms/commit/594a4e6
[b177ecc]: https://github.com/pavlovt/brace-cms/commit/b177ecc
[e0f623b]: https://github.com/pavlovt/brace-cms/commit/e0f623b
[5cb4a39]: https://github.com/pavlovt/brace-cms/commit/5cb4a39
[e84f4cc]: https://github.com/pavlovt/brace-cms/commit/e84f4cc
[a180125]: https://github.com/pavlovt/brace-cms/commit/a180125
[c04bab3]: https://github.com/pavlovt/brace-cms/commit/c04bab3
[7f532e7]: https://github.com/pavlovt/brace-cms/commit/7f532e7
[747b671]: https://github.com/pavlovt/brace-cms/commit/747b671
[9337535]: https://github.com/pavlovt/brace-cms/commit/9337535
[d216891]: https://github.com/pavlovt/brace-cms/commit/d216891
[758a331]: https://github.com/pavlovt/brace-cms/commit/758a331
[25826db]: https://github.com/pavlovt/brace-cms/commit/25826db
[6dd9712]: https://github.com/pavlovt/brace-cms/commit/6dd9712
[9aafd29]: https://github.com/pavlovt/brace-cms/commit/9aafd29
[249d8bb]: https://github.com/pavlovt/brace-cms/commit/249d8bb
[9d3478a]: https://github.com/pavlovt/brace-cms/commit/9d3478a
[f392bfd]: https://github.com/pavlovt/brace-cms/commit/f392bfd
[ff7086c]: https://github.com/pavlovt/brace-cms/commit/ff7086c
[1f606b2]: https://github.com/pavlovt/brace-cms/commit/1f606b2
[544967a]: https://github.com/pavlovt/brace-cms/commit/544967a
[fc517de]: https://github.com/pavlovt/brace-cms/commit/fc517de
[c2bc2f5]: https://github.com/pavlovt/brace-cms/commit/c2bc2f5
[6811a40]: https://github.com/pavlovt/brace-cms/commit/6811a40
[2e3b692]: https://github.com/pavlovt/brace-cms/commit/2e3b692
[e5f406c]: https://github.com/pavlovt/brace-cms/commit/e5f406c
[c70fe6a]: https://github.com/pavlovt/brace-cms/commit/c70fe6a
[12edd4f]: https://github.com/pavlovt/brace-cms/commit/12edd4f
[d1dc993]: https://github.com/pavlovt/brace-cms/commit/d1dc993
[4d2d66e]: https://github.com/pavlovt/brace-cms/commit/4d2d66e
[fd5b474]: https://github.com/pavlovt/brace-cms/commit/fd5b474
[f3bec8b]: https://github.com/pavlovt/brace-cms/commit/f3bec8b
[f08abf8]: https://github.com/pavlovt/brace-cms/commit/f08abf8
[ae967c1]: https://github.com/pavlovt/brace-cms/commit/ae967c1
[9cca08d]: https://github.com/pavlovt/brace-cms/commit/9cca08d
[94a9546]: https://github.com/pavlovt/brace-cms/commit/94a9546
[923c060]: https://github.com/pavlovt/brace-cms/commit/923c060
[90c7cf7]: https://github.com/pavlovt/brace-cms/commit/90c7cf7
[8d494d1]: https://github.com/pavlovt/brace-cms/commit/8d494d1
[81a4e08]: https://github.com/pavlovt/brace-cms/commit/81a4e08
[7a5ecf8]: https://github.com/pavlovt/brace-cms/commit/7a5ecf8
[722fbbe]: https://github.com/pavlovt/brace-cms/commit/722fbbe
[6757b56]: https://github.com/pavlovt/brace-cms/commit/6757b56
[4e2439e]: https://github.com/pavlovt/brace-cms/commit/4e2439e
[48e0b90]: https://github.com/pavlovt/brace-cms/commit/48e0b90
[3f3ee68]: https://github.com/pavlovt/brace-cms/commit/3f3ee68
[345010a]: https://github.com/pavlovt/brace-cms/commit/345010a
[308e52d]: https://github.com/pavlovt/brace-cms/commit/308e52d
[2f3c452]: https://github.com/pavlovt/brace-cms/commit/2f3c452
[1ec7318]: https://github.com/pavlovt/brace-cms/commit/1ec7318
[0905fca]: https://github.com/pavlovt/brace-cms/commit/0905fca
[08af9fd]: https://github.com/pavlovt/brace-cms/commit/08af9fd
