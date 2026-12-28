# brace-cms

## 0.57.3

### Patch Changes

- b2c69a2: Admin: the list of versions of an entry and the delivery log of a webhook keep what they showed while they load again.

## 0.57.2

### Patch Changes

- API: answers to a signed-in caller that did not say how they may be cached are `Cache-Control: private, no-cache` with `Vary: Authorization`, so a shared cache never keeps them.

## 0.57.1

### Patch Changes

- 4240906: A program made by `brace-cms build --binary` with Node 26 starts. It stopped with `No such built-in module`.

## 0.57.0

### Minor Changes

- 73be223: Sign-in: brace-auth 0.6.0 and Hino 0.29.0. A signed-in user can list and end their sessions and change their password (`/api/auth/sessions`, `/api/auth/password`). The database gets brace-auth's new tables and columns by itself at the next start; open sessions stay open.

### Patch Changes

- 3a632de: `brace-cms build` works again without `@anthropic-ai/sdk` installed, which only translating with Claude needs.
- bc90a4c: Hino 0.48.0, from npm. Nothing changes for a site.
- 8426f35: Large databases: the server no longer runs out of memory while it builds its indexes at the start. Pages after a cursor are fast however deep they are. The dashboard no longer reads every entry. Neither do the media library and the clean-up of webhook deliveries read all they have.
- cb9f151: Security: a small upload that starts with a row of comments and is no SVG no longer keeps the server busy for seconds or longer (ReDoS in the SVG check, open to anyone who may upload media).
- db71101: Admin: on a narrow screen, a table that is wider than the page shows a shadow at the edge where columns are hidden.

## 0.56.4

### Patch Changes

- Required text, textarea and rich text fields refuse a value of nothing but spaces; the sign-in forms stay as typed and say so when the server can't be reached; publish, bulk publish and scheduled publishing refuse an entry whose required relation was deleted; a redirect back to its own path with an added `#…` or `?…` is refused.

## 0.56.3

### Patch Changes

- Machine translation: size limits on the texts sent and on the answers taken (`brace-i18n` 0.3.0).

## 0.56.2

### Patch Changes

- Machine translation: an unusable answer no longer wipes a value or saves the source text as the translation. `brace-i18n` 0.2.0 fixes what its review found.

## 0.56.1

### Patch Changes

- AI assistance with Anthropic works with the newer Claude models (Opus and Sonnet 5.5 and later, Fable 5.1 and later), which refused the request; a refusal or an answer out of shape says so in the error.

## 0.56.0

### Minor Changes

- Reviewing translations: mark a value as reviewed as it is, see each field's status beside the default language's text, and find, translate or approve many entries at once from a list (`?translation=bg:missing`, bulk `translate` and `approve`).
- Machine translation with Claude, any OpenAI-compatible server or your own function besides DeepL, with a glossary and context. Values that are out of date can be translated again.
- Rich text is translated a paragraph at a time instead of piece by piece. Requests to the provider go to public addresses only, except your own `openai.baseUrl`.

## 0.55.0

### Minor Changes

- Fixes from a bug hunt over the whole repository (details in the root CHANGELOG). Before upgrading, note: a config with `min` above `max` or `minRows` above `maxRows` is now refused at start; a date that doesn't exist (31 February), a number too large to store and a rich text link to `//host` are refused when an entry is saved; restoring from the trash needs the right to create; emails of automations no longer carry fields with `access.read` rules; a form with a field named `site` also lists `submissionSite`; automatic slugs, and the ids of config automations, differ from before for names in scripts with vowel signs or other marks.
- Security: automation emails could send fields hidden by `access.read`.
- **Breaking (security):** `POST /api/visitors/verify/confirm` takes `{ token, password }`, the password chosen at sign-up, so your confirmation page has to ask for it. Without it, someone who signed up with another person's address could sign in once the owner opened the link.
- Data loss: in the admin, text typed during a refused save, fields after a broken form submit or a bulk change of a number to text, and the first of two pasted images were lost.

## 0.54.0

### Minor Changes

- API: the routes are [Hino](https://github.com/pavlovt/hino) controllers behind guards, on the same Hono app and with the same paths and answers. The `engine` option and `CMS_ENGINE` of 0.53.0, which chose between plain Hono routers and Hino during the move, are gone. `close()` of `createCms` returns a promise. Hino is inside the package until it is on npm.

## 0.53.0

### Minor Changes

- API: `CMS_ENGINE=hino` wires the routes as [Hino](https://github.com/pavlovt/hino) controllers with guards, in place of plain Hono routers. Experimental, for the time of the move to Hino: the default is still `hono`, and both answer the same. `close()` of `createCms` now returns a promise.

## 0.52.1

### Patch Changes

- cb9f151: Security: a small upload that starts with a row of comments and is no SVG no longer keeps the server busy for seconds or longer (ReDoS in the SVG check, open to anyone who may upload media).

## 0.52.0

### Minor Changes

- Admin: `admin.links` in the config adds links to your own screens to the navigation, with a label per language, the roles that see each and whether it opens in a new tab. The address is a path on the same origin or an `https:` URL.

## 0.51.2

### Patch Changes

- Fix a leak in the API: the trash and a release listed the title (and, in a release, the status) of an entry that the caller may not read, or took the title from a field the caller may not read. Such an entry is now listed by its id.

## 0.51.1

### Patch Changes

- Fix two leaks in the API: `depth` filled in the draft of a public collection's entry for a caller who may not read its drafts, and the references of a shared entry listed the entries of sites the caller's role may not use.

## 0.51.0

### Minor Changes

- Shop: digital downloads. `productFields({ downloads: true })` adds private files to a product; a paid order gives its buyer links to them in `GET /api/shop/orders` and in the confirmation email, a refund or cancel takes them back, and `shop.downloads` sets how long emailed links work (`days`) and how often an order may download a file (`times`).

## 0.50.0

### Minor Changes

- Attachments: upload fields for several files list them by name, size and type, files can be dropped onto an upload field, and new projects get an `attachments` field on pages and posts.

## 0.49.0

### Minor Changes

- Admin: the rich text editor inserts images and links to files from the media library, and uploads files pasted or dropped into the text.

## 0.48.0

### Minor Changes

- Rich text can hold images of the media library (an `image` node with alt text); `renderRichText` renders them and takes an `uploads` base address; files shown or linked in a text can't be deleted while it holds them.

## 0.47.1

### Patch Changes

- Admin: mark files private in the media library, upload private files, and pick only private files in an upload field with `private: true`.

## 0.47.0

### Minor Changes

- Private files in entries: `depth` gives a signed link to signed-in callers only, and an upload field with `private: true` takes private files only.

## 0.46.0

### Minor Changes

- Private files: a file of the media library can be marked private, and is then served only through a signed link for that one file, which expires.

## 0.45.0

### Minor Changes

- Easier for AI assistants: `brace-cms check [--json]` validates the content model alone; the MCP server has `describe_collection`, `select` and `depth`, and paging for `search_entries`, and filters with `eq` as the API does (it said `equals`, which was refused); `llms.txt` ships in the package; new projects get an `AGENTS.md` and a `check` script.

## 0.44.0

### Minor Changes

- A shop in several languages: `POST /api/shop/checkout` takes a `locale`, and `{locale}` in `shop.successUrl` and `shop.cancelUrl` becomes it. The customer comes back to the page of their language, the product titles Stripe shows are in it, and so is Stripe's own page, where Stripe has it.

## 0.43.4

### Patch Changes

- The admin fits a phone: the top bar no longer reaches past the screen, and the menu closes once a link in it is used.

## 0.43.3

### Patch Changes

- The admin's list leaves out a field the role can't read, and a passkey list shows on the account page.

## 0.43.2

### Patch Changes

- A declared environment variable whose name looks like a secret is secret unless declared `secret: false`.

## 0.43.1

### Patch Changes

- Review fixes: only admin users may write the flags brace-cms applies itself, `emailFrom` is a bare address, those flags take no overrides, a flag switch refuses to publish someone else's draft, and the AI page tells a refusal from invalid values.

## 0.43.0

### Minor Changes

- The Backups page can delete a backup, after asking.

## 0.42.3

### Patch Changes

- Index the admin sessions by user and by expiry, so deleting a user or sweeping expired sessions doesn't scan the table.

## 0.42.2

### Patch Changes

- A stock count the shop takes or puts back no longer writes a version, so sales don't push editors' saves out of the history.

## 0.42.1

### Patch Changes

- Fix: a comment, schedule or stage change on an entry page made edits that were never saved count as saved, so leaving did not ask.

## 0.42.0

### Minor Changes

- `brace-cms doctor` has a warn level and an `ai` check: a missing AI key is a warning, not a failure.

## 0.41.0

### Minor Changes

- Settings from the admin: the flags `emailFrom` and `siteUrl` replace the sender of brace-cms's mail and the address in its sign-in links.

## 0.40.0

### Minor Changes

- Finish the shop after its security review; webhooks no longer carry entries of collections with a read rule.

## 0.39.0

### Minor Changes

- Shop privacy (export, deletion, retention) and fixes from the shop review.

## 0.38.0

### Minor Changes

- Add shop refunds, order cancelling, visitor order lists and the admin Order panel.

## 0.37.0

### Minor Changes

- Add the shop's Stripe webhook, which makes orders.

## 0.36.0

### Minor Changes

- Add `POST /api/shop/checkout` with stock reservations.

## 0.35.0

### Minor Changes

- Add `productFields()`, `ordersCollection()` and the `shop` config with its checks.

## 0.34.0

### Minor Changes

- Add the `money` field and refuse request bodies with keys such as `constructor` as unknown fields instead of failing with a 500.

## 0.33.0

### Minor Changes

- AI assistance in the admin: Suggest SEO, Draft with AI, alt text suggestions, the AI settings tab and per-user limits.

## 0.32.1

### Patch Changes

- AI review fixes: localized fields, size cap, hidden characters, http provider addresses.

## 0.32.0

### Minor Changes

- AI drafts and alt text endpoints.

## 0.31.0

### Minor Changes

- AI assistance, first part: the `ai` config, a provider client, per-user limits and an SEO suggestion endpoint.

## 0.30.0

### Minor Changes

- Environment tab in the admin and the environment option on the API keys page.

## 0.29.0

### Minor Changes

- Flags tab in the admin.

## 0.28.0

### Minor Changes

- `brace-cms config diff` compares two deployments.

## 0.27.0

### Minor Changes

- Environment status route and the `environment` API key option.

## 0.26.1

### Patch Changes

- Export and import carry flag entries; a purge covers the lists of embedding collections.

## 0.26.0

### Minor Changes

- Flags in the admin's data: list, export and read tracking for stale flags.

## 0.25.0

### Minor Changes

- Typed flag reads: `readFlags` in the client and `flags` in the generated types.

## 0.24.0

### Minor Changes

- Feature flags: `GET /api/flags` and the `feature-flags` system collection, with per-site and per-locale overrides.

## 0.23.0

### Minor Changes

- `brace-cms doctor` checks the environment, database, storage, SMTP, webhooks and cache purge provider before a deploy.

## 0.22.0

### Minor Changes

- Cache purge from the admin and the API (`cache` permission, `/api/configuration/cache`), a Configuration section in the admin and a `purge` automation action.

## 0.21.0

### Minor Changes

- Environment variables can be declared with `env` and are checked at boot; `flags` in the config is validated (feature flags, first part).

- API: `If-Match` no longer accepts the `updatedAt` tags of 0.18 and before; such a request gets `412`.

## 0.20.0

### Minor Changes

- Cache invalidation: with `cache.purge` set, publishing, unpublishing or deleting a published entry, redirect changes and a change of locales or sites purge the CDN by tag.

## 0.19.2

### Patch Changes

- Admin: JSON that is not valid in another language, or in a removed row, can no longer be lost or stored as its last valid text; a save after the session ended keeps the form; a failed autosave is not sent again after a manual save or for another entry; a locked entry's rows can't be dragged; moving the stage and restoring a version wait for an autosave on its way; taking over an entry keeps what was typed.

## 0.19.1

### Patch Changes

- API: the `ETag` a write returns names that write's revision, also when another write came in while an after hook ran; a publish is refused with `409 stage` when the entry was moved to another stage while its checks ran; a slug made by the request is made again when a `beforeChange` hook changed the data; a `412 stale` carries the current `revision` and `ETag`; an import that brings a deleted entry back, and a field rename or removal, raise the revision.

## 0.19.0

### Minor Changes

- API and admin: entries get a revision counter used for ETag and If-Match, writes that lose a race are refused, versions, redirects and webhook rows commit with the entry

## 0.18.0

### Minor Changes

- Schema and API: cache.purge config (Cloudflare, Fastly, URL) and a purge delivery queue

## 0.17.0

### Minor Changes

- API: Cache-Tag and Surrogate-Key headers on public cached reads

## 0.16.0

### Minor Changes

- API and schema: retention of publish versions and webhook deliveries, autosave squash anchored to the first autosave, webhook payloads omit fields with access.read

## 0.15.0

### Minor Changes

- API: backups in a worker thread, DELETE /api/backups/:name and backups.keep, derived tables rebuild after writes made without triggers

## 0.14.0

### Minor Changes

- Schema, API and admin: validation issues carry a code and parameters (details), shown in en, bg and ar

## 0.13.0

### Minor Changes

- API and admin: a media file that entries use can't be deleted (409 with the entries), field access rules see the stored document

## 0.12.4

### Patch Changes

- API and admin: multi-table deletes run in one transaction, unpublish, stage and version restore send If-Match

## 0.12.3

### Patch Changes

- Schema: Mastodon embeds are frames only for servers the site lists

## 0.12.2

### Patch Changes

- Admin: editing data-loss fixes, Arabic layout with logical CSS, keyboard and dialog improvements

## 0.12.1

### Patch Changes

- API: batched populate and tree paths, hidden fields are removed before relations are loaded

## 0.12.0

### Minor Changes

- CLI: --host, graceful shutdown, empty env vars count as unset, build --binary fixes, sharp as an optional peer, scaffold type-checks

## 0.11.1

### Patch Changes

- API: indexes for published unique and slug lookups, tree parents, descending lists and the purge queries; the index reconciler replaces changed definitions

## 0.11.0

### Minor Changes

- Schema and API: a required many relation or upload refuses [], conditional fields are skipped when their condition is false, validate runs in localized nested fields

## 0.10.0

### Minor Changes

- API, schema and admin: embeds render as a sandboxed iframe built by brace-cms, SVG uploads download unless asked for as an image, baseline security headers, backup downloads are audited

## 0.9.0

### Minor Changes

- API and admin: turning two-factor on or off, removing a passkey and unlinking a provider ask for the password again and end the account's other sessions and pending code steps, for admin users and for site visitors (brace-auth 0.2.0). Calls without a `password` now get `401`.

## 0.8.0

### Minor Changes

- API: webhooks, automations' calls, oEmbed lookups and the WordPress image download refuse loopback, private, link-local and cloud metadata addresses (also after a redirect and against DNS rebinding). A webhook to an intranet address now fails unless the new config option `webhooks.allowPrivate: true` is set.

## 0.7.2

### Patch Changes

- Admin: the rich embed field keeps its stored link reactive, and `ActionResult`, `SubmitFunction` and the search parameters are typed as SvelteKit 3 has them, so `braceml check` finds no errors in the admin's templates.

## 0.7.1

### Patch Changes

- API: publishing a release runs each item's `access.publish` rule and validation, and publishes nothing if one item fails; the rule is also checked when an item is added or the release is scheduled.

## 0.7.0

### Minor Changes

- API: `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` are trusted only with `trustProxy`, which is now `true` (one proxy hop) or a number of hops, read from the right. A loopback address is no longer trusted by itself, so behind any proxy, TLS included, set `trustProxy: true`; without it admin sign-in fails with a 403 "Cross-site POST form submissions are forbidden". The cross-site check of the login behind a proxy compares the scheme too and honours `Sec-Fetch-Site`, and the in-memory rate limiters are bounded and keep a locked key.

## 0.6.1

### Patch Changes

- API: enforce a 50-megapixel image ceiling on upload and in `sharp` (`limitInputPixels`), extract `cover` crops before resizing, bound concurrent variant jobs, and clean up `.tmp` files safely.

## 0.6.0

### Minor Changes

- API: scope preview tokens to a single `{ collection, id, site, exp }` entry, restrict preview `populate`/`treePath` to published related and ancestor entries, enforce entry-level read and update permissions when issuing preview links, and add `POST /api/preview/rotate` to revoke active preview tokens. Earlier 1-hour preview links stop working.

## 0.5.7

### Patch Changes

- API: reject `?sort=` on fields with `access.read` and prototype keys such as `constructor`, skip `?q=` when the title field has `access.read`, and refuse reserved route names as MCP entry IDs.

## 0.5.6

### Patch Changes

- Admin: type-check the admin server code in `pnpm check` and fix unnarrowed `ApiResult` checks in the entry and login handlers.

## 0.5.5

### Patch Changes

- Admin: file sizes under a kilobyte read "272 bytes" instead of "272 byte", and the second card of the login page no longer has twice the space at its top.

## 0.5.4

### Patch Changes

- Admin: signing in with a provider (Google, GitHub and the others) and linking one on the account page no longer end in an error page. SvelteKit 3 refuses to redirect to another site unless told to.

## 0.5.3

### Patch Changes

- Admin: saying no to deleting a visitor or turning off their two-factor keeps them as they were. The audit log's Action menu resets with "Clear filters". A new field in the content model builder stays open while it is named. The media details keep the space before the size. Pages have one main landmark. Deleting a form submission returns to the filtered list, and a new automation says "Saved".

## 0.5.2

### Patch Changes

- The package's homepage is the documentation site, `https://pavlovt.github.io/brace-cms/`.

## 0.5.1

### Patch Changes

- 95fe33c: API: sign-in now comes from the brace-auth library. An invite keeps its role in a JSON `data` column; databases are migrated when the server starts, and an older version can't add invites to a migrated database.
- API: Hono 5 and brace-auth 0.1.1, which supports it. Nothing changes for users.
- d515a6e: Admin: adding a comment, scheduling, moving the stage and other actions on an entry's page no longer discard edits that are not saved yet.
- b6cd1c3: Admin: buttons in the lists of webhooks, API keys and redirects no longer reset or empty the half-filled form above them.
- aa22f90: Admin: leaving an automation, the content model builder, the webhooks, API keys, users or redirects page, or closing a file's details, with changes that are not saved asks first.
- 48fe285: Admin: leaving an entry with changes that are not saved asks whether to save them, leave without saving or keep editing.

## 0.5.0

### Minor Changes

- 6811a40: Link and unlink sign-in providers on the Account page of the admin.
- 7a5ecf8: `admin: { brandColor, cssVariables }` in the config changes the colours of the admin.
- f08abf8: Automations: `automations` and `automationTargets` in the config, `/api/automations` and an admin page. A trigger, conditions and actions (email, webhook, set, publish, unpublish, stage, create) run as a named role. `automations` is now a reserved collection slug.
- 9d3478a: A content-type builder: `brace-cms dev` lets admins make collections in the admin, saved in `cms.schema.json`, which `cms.config.ts` adds with `fromSchema()`. `builder` is now a reserved collection slug.
- 6dd9712: Bulk actions on entries, a choice of list columns, and saved views.
- 3f3ee68: Comments and tasks on entries (`/api/<collection>/<id>/comments`), with your open tasks on the dashboard.
- 0a442d3: CORS: `cors: { origins: [...] }` in the config lets sites on those origins call the API and read uploads from the browser, with an API key or none. Cookies never work across origins.
- ae967c1: Lists can be paged by cursor (`after`, `next`) and can skip the count (`total=0`).
- 90c7cf7: The dashboard lists recent changes, entries waiting for review and what is scheduled (`GET /api/dashboard`). `dashboard` is now a reserved collection slug.
- 48e0b90: Editors see when someone else has an entry open, and writes with `If-Match` are refused (`412`) when the draft changed meanwhile.
- 8d494d1: Password reset and sign-in links by email. `url` is the public address of the admin, which the links are made from, and `auth.magicLinks` turns on sign-in links.
- 7f532e7: An `embed` field and rich text embeds for YouTube, Vimeo, Bluesky and Mastodon links, looked up with oEmbed on save.
- 81a4e08: `index: true` on a field indexes its value for `where` and `sort`. SQLite now runs with `synchronous = NORMAL` (`database.synchronous: 'full'` restores the old setting) and waits for a locked database.
- c04bab3: Field renames: `renamedFrom` on a field, and `brace-cms rename` moves the stored values.
- da6fe0b: Filtering: `?where[category][eq]=news` with `eq`, `ne`, `in`, `nin`, `lt`, `lte`, `gt`, `gte`, `contains` and `exists` on lists; `select=title,slug` to return only some fields; and `depth` up to 3 to fill relations of related entries. A `depth` other than 0 to 3 is now a 400.
- f392bfd: Forms: `forms` in the config, `POST /api/forms/<slug>`, email over SMTP (`email` in the config), spam protection, retention, CSV export and admin pages. `forms` is now a reserved collection slug.
- 80f6115: Full-text search: `?search=words` on lists looks through text, textarea and rich text with SQLite FTS5, best matches first. It reads the published copy unless `draft=1`, follows the locale and site, and never looks in fields with a read rule.
- a5928d9: Hooks and custom endpoints: `beforeChange`, `afterChange` and `afterDelete` on a collection, with a priority, a timeout and an error policy, and `endpoints` for routes of your own under `/api`. A failing after hook undoes the change.
- 0905fca: Published reads have an `ETag` and answer `If-None-Match` with `304`. `cache: { maxAge }` on a public collection sets `Cache-Control: public, max-age` for requests without a token.
- a180125: `brace-cms export`, `import` and `seed`: content as JSON.
- 5cb4a39: Use brace-cms in your own app: `createCms` from `@brace-cms/cms/server`.
- 6d1757a: Localisation: `localization: { locales }` in the config and `localized: true` on a field store a value per language. The API reads one with `?locale=bg&fallback=en` (the default locale's plain value without `locale`, the maps with `locale=all`), and a write with `?locale=bg` changes only that language. The admin gets language tabs that show which translations are missing or out of date, and Arabic and other right-to-left fields run right to left. Slugs and unique fields are unique per language. `locales` is now a reserved collection slug, and `onPreview` passes the `locale` being edited.
- 1ec7318: Missing localized text can be translated with DeepL (`translation.deepl` in the config), and is marked for review.
- 9aafd29: An MCP server at `/api/mcp`, so AI assistants can read and edit content with an API key.
- 4e2439e: Files can be put in folders and tagged (`folder`, `tags`), without changing their URLs.
- af0cb7f: Modules: group hooks and endpoints with the permissions they need, and their `ctx` does only that. Admins see them under Settings. `modules` is now a reserved collection slug.
- fd7b2dd: Multi-site: `sites` in the config gives each site its own entries, settings and, if you like, languages, with `shared: true` on collections that all sites use. The API picks the site from `?site=shop`, then the request's host, then the first site, and the admin gets a site switcher. Media is per site or shared, roles can be limited to some `sites`, webhooks carry the `site`, and a per-site singleton's id becomes `settings:shop`. `sites` is now a reserved collection slug, and `preview` gets `{ site }` as a second argument.
- ff7086c: Files can be kept in an S3-compatible bucket (`media.storage` in the config) instead of the `uploads` folder.
- e0f623b: An OpenAPI 3.1 document at `/api/openapi.json`, generated from the config for the collections the caller may read.
- d216891: Collections can be ordered by hand (`orderable: true`) and nested (`tree: true`, with a `path` made of slugs).
- e84f4cc: Outside logins: `auth.resolveUser` in the config signs in users a login proxy or your own app knows, and `auth.passwordLogin: false` turns off password login.
- d33aca0: Adding a passkey asks for the account's password again, and a password reset removes the account's passkeys. `POST /api/auth/passkeys` and `/api/visitors/passkeys` take `password`.
- c2bc2f5: A passkey can answer the code step of two-factor login.
- 722fbbe: Sign in with a passkey (`auth.passkeys`). Needs the optional `@simplewebauthn/server`.
- b177ecc: Realtime: server-sent events for changes to a collection or an entry, at `/api/:collection/events`.
- 758a331: Redirects: old paths are kept when published ones change, and can be added by hand; `GET /api/redirects` lists them.
- 594a4e6: Reverse relations: `GET /api/:collection/:id/references` and a "Used in" list in the admin. Deleting an entry that others point to now answers `409 referenced` unless `?force=1`.
- 544967a: The package is published as `@brace-cms/cms`; the `brace-cms` command is unchanged. Change imports from `brace-cms` to `@brace-cms/cms`.
- 9337535: `seoFields()`: a ready-made SEO group, with length hints and a search preview in the admin.
- 345010a: `brace-cms build` writes one `app.mjs`, or with `--binary` one executable, with the content model, the API and the admin inside.
- 08af9fd: Slow requests and database statements are logged. Clean-ups of old rows run in batches and bulk actions give other requests a turn.
- 6757b56: Sign in with Google, Microsoft, GitHub, Apple or an OIDC provider (`auth.providers`, `auth.defaultRole`). Needs the optional `oauth4webapi`.
- 747b671: A `tags` field: short strings that can be filtered and searched, with suggestions from the values in use.
- 25826db: Deleted entries go to a trash, where they can be restored for 30 days. Deleting no longer removes an entry at once.
- 07669a5: Two-factor login: users can turn on a 6-digit code from an authenticator app (scanned from a QR code, with single-use backup codes) under Account. Admins can require it of everyone and reset it for a user, and `brace-cms reset-two-factor <email>` recovers a locked-out admin. `account` is now a reserved collection slug.
- a628a91: Generated types and a typed client: `brace-cms types` writes the types of the content model, and `@brace-cms/cms/client` reads the API with checked `where` filters and typed results.
- 308e52d: `versions.days` drops old versions. Versions made by publishing are now always kept and don't count toward `versions.max`.
- 1f606b2: Passkeys for visitor accounts: `visitors.passkeys` in the config.
- fd5b474: A visitor can export and delete their data (`/api/visitors/me/export`, `DELETE /api/visitors/me`); admins can too. Form submissions sent by a signed-in visitor remember who sent them.
- 923c060: Visitors can sign in through the providers of `auth.providers` (`visitors.providers`).
- fc517de: Two-factor login for visitor accounts, with an authenticator app or backup codes.
- 9cca08d: Visitor accounts: sign-up, login and a profile for the people who visit a site, kept apart from admin users, and usable in access rules as `visitor`. `visitors` is now a reserved collection slug.
- 249d8bb: `brace-cms import --from wordpress` brings in a WordPress export: posts, pages, categories, tags, authors and images.

### Patch Changes

- e5f406c: The admin calls the API in process when brace-cms serves both.
- 94a9546: A performance guide, with a benchmark that times the common requests on up to 100,000 entries.
- 42ba019: The admin uses BraceML 0.7.0.
- 12edd4f: `depth` fetches the related entries of each level in one query per collection.
- e43fa2d: Public lists and slug checks no longer read every entry of a collection, so they stay fast as content grows.
- 2e3b692: An import checks the whole file before it takes the database write lock.
- 2f3c452: Review of the login code: a visitor's good logins no longer count toward the limit on failed ones, and an account made with someone else's email loses its password when the owner proves the email through a provider or a sign-in link.
- c70fe6a: What points to an entry is read from a table of references kept up to date on save, so deleting and "used in" no longer read every entry.
- d1dc993: The warning for a slow request names its slowest statement.

## 0.4.6

### Patch Changes

- Audit log: every change, with who made it, when, what it touched and the address and browser it came from, including logins and failed logins. Admins read it under **Audit log**, or per entry from the editor's **Activity** link. Rows are kept for `audit: { days }` (365 by default); `trustProxy: true` trusts `X-Forwarded-For` behind your own proxy. `audit` is now a reserved collection slug.

## 0.4.5

### Patch Changes

- Review workflow: a collection's `workflow` lists stages such as draft, in review and approved, with the roles that may move entries into each. Entries can be published only at the publish stage and go back to the first stage when they are; schedules and releases check the stage too. The admin shows the stage, moves entries, and filters lists by stage. `stage` is now a reserved field name, and `entry.stage` a webhook event.

## 0.4.4

### Patch Changes

- Access rules: functions in a collection's `access` (`read`, `create`, `update`, `delete`, `publish`) and a top-level field's `access` (`read`, `update`) narrow what roles and API keys may do. Fields a caller can't read are left out of every response, and values sent for fields it can't change are ignored. `GET /api/:collection/:id/access` says what the caller may do with an entry, and the admin hides what the rules refuse.

## 0.4.3

### Patch Changes

- 9c67fdb: The admin uses BraceML 0.5.0. The label of a required array or blocks field keeps its space before the `*`.
- Users and roles: admins invite people by link under **Users**, as admin, editor (all content, no settings) or author (their own drafts, no publishing), or as a role of your own from `roles` in the config. Users from before become admins. `users`, `invite` and the field name `createdBy` are now reserved.

## 0.4.2

### Patch Changes

- The admin's side panels (History, the file picker, and a file's details) are as wide as intended; the Sheet's own width rule had kept them narrow, cutting off the History diff.

## 0.4.1

### Patch Changes

- The README is now a short introduction that links to the new documentation site, https://pavlovt.github.io/brace-cms/, where the guides and the API reference are.

## 0.4.0

### Minor Changes

- Preview links and live preview: a `preview` function on a collection gives the editor a Preview button, with a signed token that reads drafts for an hour, and a Live preview pane that sends each change to the site; `onPreview` and `previewToken` in `brace-cms` are the site's side. This completes 0.4, "Publishing workflow": version history, autosave, webhooks, scheduling, releases and preview.

## 0.3.5

### Patch Changes

- Releases: group publishes and unpublishes of several entries and run them together in one transaction, now or at a scheduled time, with a `release.publish` webhook. The admin has Releases pages and "Add to release" in the editor. `releases` is now a reserved slug.

## 0.3.4

### Patch Changes

- Scheduled publishing: publish or unpublish an entry at a set time, from a Schedule box in the editor or `/schedule` in the API. Items run on time, or at startup if the server was down. `schedules` is now a reserved slug.

## 0.3.3

### Patch Changes

- Webhooks: on publish, unpublish and delete, signed with HMAC-SHA256, retried for about two and a half hours, with a delivery log, Resend and Send a test in a new Webhooks page. `webhooks` is now a reserved slug.

## 0.3.2

### Patch Changes

- Autosave: the editor saves the draft two seconds after you stop typing and shows whether it worked. `PATCH …?autosave=1` marks the version as an autosave, and autosaves by the same person within 10 minutes share one version.

## 0.3.1

### Patch Changes

- Version history: every save, publish and restore keeps a copy of the entry with who made it, up to `versions.max` (100) per entry. The editor has a History panel with a word-level diff and Restore, and the API has `/versions` endpoints.

## 0.3.0

### Minor Changes

- Blocks: a `blocks` field holds an ordered list of typed blocks, each with its own fields, reordered in the admin by dragging. Array rows can be dragged too. This completes 0.3, "Richer content": more field types, unique fields and custom validation, groups, arrays and conditional fields, singletons, the media library with resized images, rich text and blocks.

## 0.2.6

### Patch Changes

- Rich text: a `richText` field stored as a checked document tree, edited in the admin with a Tiptap toolbar, and `renderRichText()` and `richTextToText()` in `brace-cms` to show it on a site.

## 0.2.5

### Patch Changes

- Resized images: `?w=`, `?h=`, `?fit=` and `?format=` on an uploaded image give a resized copy, cropped around the focal point, made by sharp when it is installed and cached on disk. Without sharp the original is sent. The admin's thumbnails ask for small copies.

## 0.2.4

### Patch Changes

- Media library: uploads stored next to the database with their type, image size, alt text and focal point; an `upload` field type; a Media page in the admin with drag-and-drop upload, and a file picker in the editor. Files are public, recognised by their content, and served so they can't run scripts. `media` and `uploads` are now reserved slugs.

## 0.2.3

### Patch Changes

- Singletons: `single: true` on a collection gives it exactly one entry, read and written at `/api/<slug>` without an id, with drafts and publishing as usual. The admin opens it straight in the editor.

## 0.2.2

### Patch Changes

- Group and array fields, at any depth, and `condition` to show a field only when another has a given value. Relations, `depth=1` and custom validators work inside groups and arrays, and errors name nested fields by path (`links.0.url`). An empty required field now says "Required", and conditional fields are checked in the same round as the rest.

## 0.2.1

### Patch Changes

- New field types `slug`, `email`, `url`, `json`, `color` and `datetime`; `unique: true` on fields, kept by SQLite; and `validate(value, doc)` for your own checks. A slug left empty is made from its source field. The admin edit form now sends the entry as JSON, and `publishedAt` is now a reserved field name.

## 0.2.0

### Minor Changes

- Backups: `brace-cms backup [file]`, and a Backups page in the admin to make and download them. This completes 0.2, "Safe to deploy": login, API keys, public collections, drafts and publishing, and backups.

## 0.1.3

### Patch Changes

- Drafts and publishing. Saving an entry changes its draft; the API returns the published version unless `?draft=1` is sent with a session or a read-write key. New endpoints `POST /api/:collection/:id/publish` and `/unpublish`, and `?publish=1` on create and update. The admin shows each entry's status and has Publish and Unpublish buttons. Entries in an existing database stay published.

## 0.1.2

### Patch Changes

- API keys, read-only or read-write and optionally limited to some collections, managed on a new API keys page in the admin. `access: { read: 'public' }` on a collection lets anyone read it without a key. The collection slugs `auth`, `keys`, `login`, `setup` and `backups` are now reserved.

## 0.1.1

### Patch Changes

- Admin users and login. The first visit to the admin creates the first admin account. Every API request except `/api/auth/*` now needs a session token (`Authorization: Bearer <token>`); after 5 failed logins an email is locked for 15 minutes.

## 0.1.0

The first version, published to npm.

- The `brace-cms` package and command: a Hono and SQLite content API for the collections in `cms.config.ts`, with paging, sorting, title search and relations, and a SvelteKit admin written in BraceML, served together on one port.
