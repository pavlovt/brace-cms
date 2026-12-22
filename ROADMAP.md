# brace-cms roadmap

brace-cms aims to be **the smallest CMS you can trust in production**: one npm package, one
process, one SQLite file, MIT licensed, with an admin written in BraceML. Each feature below is
the best version we found in another CMS, cut down to fit that.

The CMSs we take from:

| CMS | What it does best |
|---|---|
| **Payload** | Content model in TypeScript; access control and hooks as functions; blocks; versions, drafts and autosave; live preview; generated types |
| **Strapi** | Visual content-type builder; draft and publish; content history; review workflows; Releases; API tokens |
| **Contentful** | Clean content model; references; separate delivery and preview APIs; scheduled publishing; webhooks; environments |
| **SveltyCMS** | Typed field widgets with their own validation; per-field localisation and access; first-run installer; themes. Ideas only, because it is under the Business Source License. |
| **PocketBase** *(added)* | One binary and one SQLite file; built-in auth; access rules written as filter expressions; realtime subscriptions; backups from the admin |
| **Directus** *(added)* | Fine-grained roles and permissions; flows (automation); revisions on every change |
| **Sanity** *(added)* | Rich text stored as structured data (Portable Text); content releases; comments and tasks on documents; visual editing |
| **DatoCMS / Prismic / Storyblok** *(added)* | Page building from blocks ("modular content", "slices"); image transforms on request; visual editing |
| **EmDash** *(added)* | Plugins that declare their permissions and run in a sandbox; ordered hooks with timeouts and error policies; plugin admin pages described as JSON; a built-in MCP server; embed, tags and SEO fields, and forms, from its plugins |

A feature-by-feature comparison is in [docs/comparison.md](docs/comparison.md).

Each phase below ends in a release someone can use. Phases are ordered by what blocks real use
first: security, then editing, then the publishing workflow.

---

## 0.1: Content model, API and admin (done)

- Collections defined in `cms.config.ts`, with text, textarea, number, boolean, date, select and
  relation fields.
- REST API: list, read, create, update and delete, with paging, sorting, title search and `depth=1`.
- Admin: lists, edit forms generated from the fields, validation, and English, Bulgarian and
  Arabic (right-to-left).
- One npm package. `npx brace-cms` serves the API and the admin on one port.

## 0.2: Safe to deploy (done)

**Goal:** someone can put brace-cms on a public server without leaving content open to anyone.

| Feature | Taken from | Notes |
|---|---|---|
| Admin users, login and sessions | PocketBase, Payload | Passwords hashed with `node:crypto` scrypt; cookie sessions in SQLite. No new dependencies. |
| First-run installer | SveltyCMS, PocketBase, Strapi | With no users yet, the admin opens a "create the first admin" screen. |
| API keys: read-only or read-write, scoped to collections | Strapi API tokens, Contentful's delivery/management split | Only a hash is stored; the key is shown once. |
| Public read access per collection | PocketBase rules | `access: { read: 'public' }` in the config. Everything else needs a key. |
| Drafts and publishing | Contentful, Strapi 5 | Every entry has a published version and a draft. The API returns published content unless it gets a preview key and `?draft=1`. |
| Backups | PocketBase | `brace-cms backup` and a button in the admin, using SQLite's `VACUUM INTO` (a consistent copy while the server runs). |
| Rate limiting on login | | Brute-force protection. |

## 0.3: Richer content (done)

**Goal:** enough to build a real marketing site or blog.

| Feature | Taken from | Notes |
|---|---|---|
| Media library | Payload uploads, Strapi | Uploads stored on disk, with alt text (required for images), size and dimensions. Fields of type `upload`. |
| Image variants on request | DatoCMS (imgix), Contentful Images API | `/media/:id?w=800&format=webp`, cached on disk. Needs `sharp`, the first native dependency, so it's optional. |
| Focal point | Payload, Sanity hotspot | Crops keep the chosen point in the frame. |
| Rich text as structured JSON | Sanity Portable Text, Payload Lexical | Stored as a document tree, not HTML. Helpers render HTML. Editor: Tiptap/ProseMirror. The editor mounts with an action until BraceML supports `{@attach}`. |
| Blocks field (page builder) | Payload blocks, Strapi dynamic zones, Prismic slices | An ordered list of typed blocks; reordering by drag-and-drop. |
| Group and array fields | Payload, Strapi components | Nested fields and repeaters. |
| More field types | | `slug` (filled from the title, unique), `email`, `url`, `json`, `color`, `datetime`. |
| Unique fields and custom validation | Payload `validate` | `unique: true` (enforced in SQLite); a `validate(value, doc)` function in the config. |
| Conditional fields | Payload `admin.condition` | Show a field only when another field has a given value. |
| Singletons ("globals") | Payload globals, Strapi single types | One-entry collections for site settings, navigation and footer. |

## 0.4: Publishing workflow (done)

**Goal:** a team can work on content safely and see it before it goes live.

Drafts stay valid: every save, autosaves included, checks the required fields, so any draft can
be published, previewed or put in a release. The review workflow moved to 0.5, because who may
move an entry between stages depends on roles.

| Feature | Taken from | Notes |
|---|---|---|
| Version history with diff and restore | Payload versions, Strapi content history, Directus revisions | Every save keeps a version. Side-by-side diff per field. |
| Autosave | Payload | Drafts save as you type. Autosaves are squashed so history stays readable. |
| Preview links | Contentful, Payload | A preview URL pattern per collection, with a signed, short-lived draft token. |
| Live preview | Payload live preview, Sanity Presentation, Storyblok | The site in an iframe next to the form, updated through `postMessage` while you type. |
| Scheduled publish and unpublish | Contentful, Sanity, Strapi | A small scheduler in the same process; no external queue. |
| Releases | Strapi Releases, Sanity content releases, Contentful Launch | Group changes to several entries and publish them together. |
| Webhooks | All of them | On publish, unpublish and delete, with retries and a delivery log in the admin. Lets a static site rebuild itself. |

## Milestone: documentation site on pavlovt.github.io (built; live after the next push)

**Goal:** someone who has never seen brace-cms can learn it from a website, the way BraceML is
learned from [its site](https://pavlovt.github.io/braceml/). It comes after 0.4, once drafts,
media, blocks and the publishing workflow are there to document.

| Item | Notes |
|---|---|
| Documentation site at `pavlovt.github.io/brace-cms/` | Built like the BraceML playground: SvelteKit with adapter-static, page templates in BraceML, Tailwind and shadcn-svelte, Paraglide in English and Bulgarian. Its source lives in this repo (`apps/site`), and a GitHub Pages workflow deploys it. |
| Guides | Getting started; the content model (every field type and option); drafts, publishing and the workflow; media and images; API keys and access; backups and deployment. Written as markdown in `docs/` and rendered at build time, so the repo and the site say the same thing. |
| Reference | The REST API, generated from the config where it can be (the OpenAPI document of 0.6 can take over later), the CLI and the config options. |
| A tour of the admin | Screenshots of the main screens in light and dark, and in a right-to-left language. A static site can't run the CMS itself. |
| `llms.txt` | A short reference for AI assistants, as BraceML has. |
| A place on pavlovt.github.io | A brace-cms entry on the home page, with a banner from the site's cover generator (`covers/make_covers.py`) like BraceML's, and links between the brace-cms and BraceML sites. |

## 0.5: Localisation, multi-site and permissions (done)

**Goal:** multilingual sites, several sites from one install, and teams with different roles.

Locales and sites are both dimensions of an entry, so they share one design: a query parameter
on the API, a switcher in the admin, and access rules that can name them.

**Fixes first.** A benchmark of 0.4.6 found two queries that read every entry of a collection, so
they slow down as content grows. With 100,000 posts, a public list takes about 1 second and
creating a post about 0.6 seconds, and because `node:sqlite` is synchronous, nothing else is
served meanwhile. The admin's draft lists and single reads stay under 10 ms.

| Fix | Notes |
|---|---|
| An index for published lists | Public lists filter on `published IS NOT NULL` and sort by `published_at`, but the only index is on `(collection, updated_at)`. A partial index on `(collection, published_at, id) WHERE published IS NOT NULL` took the list query from 758 ms to 0.2 ms, and its count from 217 ms to 6 ms. |
| Slug checks that use the unique index | The check for a taken slug builds its JSON path as `'$.' \|\| ?`, which the unique index on `'$.slug'` doesn't match. Writing the field name into the SQL, as the unique indexes themselves do, took it from 567 ms to under 0.01 ms. |

| Feature | Taken from | Notes |
|---|---|---|
| Per-field localisation | Payload `localized: true`, SveltyCMS, Contentful | Marked per field; values stored per locale in the entry JSON. API: `?locale=bg&fallback=en`. Kept separate from the admin's Paraglide translations. |
| Locale tabs and translation status in the editor | Contentful, Strapi | Shows which locales are missing or out of date. |
| Multi-site | Payload multi-tenant plugin, Directus, Storyblok spaces | Sites listed in the config, each with its own domain, locales and settings singletons. A collection is per site or shared; per-site entries carry a `site` value. API: `?site=shop`, or picked from the request's host. A site switcher in the admin. One organisation's sites, not isolation between customers (see multi-tenancy below). |
| Roles | Directus, Strapi | Admin, editor and author by default, plus custom roles. |
| Review workflow (optional) | Strapi review workflows | Stages such as draft, in review and approved, with the roles that can move entries between them. |
| Access rules per collection and per field | Payload access functions, PocketBase rule expressions, SveltyCMS | Functions in the config: `access: { update: ({ user, doc }) => doc.author === user.id }`. Field-level read and update. Rules see the site, so an editor can be limited to one site. |
| Audit log | Directus activity | Who changed what, when, from where. |
| Two-factor login | Directus, PocketBase MFA | A 6-digit code from an authenticator app after the password (TOTP, RFC 6238), so Google Authenticator, Microsoft Authenticator, Apple Passwords, 1Password, Bitwarden and the like all work. Built on `node:crypto`; no new dependencies. Turned on per user by scanning a QR code, with single-use backup codes; an admin can require it for everyone and reset it for a user. The login rate limit covers the code step too. Only for brace-cms's own password login: outside logins (0.6) do their own checks. |

## 0.6: Developer experience (done)

**Goal:** brace-cms is pleasant to build a site on.

| Feature | Taken from | Notes |
|---|---|---|
| Generated TypeScript types and a typed client | Payload `generate:types` | `brace-cms types` writes the types; `@brace-cms/cms/client` gives `cms.posts.list({ where })` with checked fields. |
| Filtering | Payload `where`, Directus filter | `?where[category][eq]=news`, `in`, `lt`, `contains`, `exists`; field selection; relation depth up to 3. |
| Full-text search | | SQLite FTS5, kept up to date by triggers. Cheap, fast, and no search server. |
| Reverse relations ("used in") | Contentful, Sanity references | Which entries point to this one. Also blocks deleting an entry that is still referenced, unless forced. |
| Hooks and custom endpoints | Payload hooks, PocketBase, EmDash hooks | `beforeChange`, `afterChange` and `afterDelete` in the config; extra Hono routes. A `before` hook can change the data or cancel with a reason; an `after` hook can't change the outcome. Each hook has a `priority` (lower runs first, default 100), a timeout (default 5 seconds) and `onError: 'abort' \| 'continue'` (default `abort`, which rolls the change back). |
| Declared permissions for hooks and endpoints | EmDash plugin capabilities | A group of hooks and endpoints (a "module") can list what it needs, such as `content:read`, `content:write`, `content:publish`, `media:read` or `network` with allowed hosts. Its `ctx` then has only those calls, and a `fetch` to an unlisted host throws. Not a sandbox, since modules run in the same process, but it catches mistakes and is the base of a later plugin API. Admins see each module's permissions under Settings. |
| Realtime | PocketBase, Directus | Server-sent events for changes to a collection or entry. |
| OpenAPI document | Strapi documentation plugin | Generated from the config, at `/api/openapi.json`. |
| Use as a library | Payload | Mount the API and admin in an existing Node or Hono app, not only through the CLI. |
| Outside logins | Payload auth strategies, Directus | `auth: { resolveUser(c) }` in the config turns a request into a user (id, email, role) or `null`. Lets the app brace-cms is mounted in, or a login proxy in front of it (Cloudflare Access, Tailscale, oauth2-proxy), sign people in; roles, access rules and the audit log then apply as usual. Checked after API keys and before the session cookie. A user with the same email as an existing one is that user. Password login can be turned off once this is set up. |
| Import, export and seeding | | `brace-cms export` and `import` as JSON; seed files for development. |
| Field renames | | Renaming a field in the config moves the stored data, with a confirmation step. JSON storage makes this a data change, not a schema migration. |
| Embed field | EmDash embeds plugin | `type: 'embed'`: paste a YouTube, Vimeo, Bluesky, Mastodon or similar link. On save the API asks the provider (oEmbed) and stores the URL, provider, title, thumbnail and embed HTML, so sites render it without calling out. Only known providers are called. Also an embed node in rich text. |
| Tags field | EmDash field-kit | `type: 'tags'`: a list of short strings, typed with Enter or picked from values already used in that field. For free-form labels; a `relation` to a tags collection stays the choice when tags need their own pages. |
| SEO fields | EmDash SEO plugins (community) | `seoFields()` from `@brace-cms/cms` gives a ready-made group: title, description, image, canonical URL and `noindex`, with length hints and a search-result preview in the editor. A plain group underneath, so it can be extended or left out. |
| Redirects | Payload redirects plugin, WordPress Redirection, Drupal Redirect | When the slug of a published entry changes, the old path is kept as a redirect to the entry. A redirects collection holds these and hand-made ones (from, to, 301 or 302), with loops refused. Sites read them from `GET /api/redirects` and apply them, since brace-cms doesn't serve the site. |
| Manual order and trees | Payload nested docs plugin, Directus, Drupal taxonomy | `orderable: true` on a collection gives entries an order set by drag-and-drop in the list. `tree: true` adds a parent relation, a tree view in the admin and a path built from the parents' slugs, for nested pages, navigation and categories. Cycles are refused. |
| Trash | Payload trash, WordPress, Directus archive | Deleting moves an entry to the trash, where it stays for 30 days (configurable) and can be restored with its versions; emptying it is the real delete. The API leaves trashed entries out. A trashed entry frees its unique values, so a restore checks them again. Webhooks and the audit log see the move to the trash as a delete. |
| Bulk actions and saved views | Strapi, Directus, Payload | Select entries in a list to publish, unpublish, trash, move to a review stage or set a field. Each entry is checked against the access rules and gets its own version and audit log line. Lists get a choice of columns, and filters, columns and sorting can be saved as views, for one user or shared. |
| CORS | | `cors: { origins: [...] }` in the config, so sites on other domains can call the API from the browser with API keys or none. Same-origin only by default; the admin's session cookie never works across origins. |
| MCP server | EmDash, Directus | `/api/mcp` (Streamable HTTP), so AI assistants can read and edit content. Its tools (list, read, search, create, update, publish) are generated from the config and the OpenAPI document. It signs in with an API key, so the key's scopes and the access rules apply: a read-only key gets only the read tools. Writes make drafts; publishing needs a key allowed to publish. |
| Import from WordPress | | `brace-cms import --from wordpress export.xml` reads a WordPress export (WXR): posts, pages, categories, tags and authors, with images downloaded into the media library and HTML turned into rich text. A mapping file names the collections and fields; a dry run reports what would be created and what can't be converted. Other CMSs go through the JSON importer above. |

## 0.7: Visual content-type builder (done)

| Feature | Taken from | Notes |
|---|---|---|
| Build collections and fields in the admin | Strapi Content-Type Builder, SveltyCMS | Writes the same config that you'd write by hand. Development mode only, as in Strapi. |

The builder writes `cms.schema.json`, which the TypeScript config imports with `fromSchema` and adds
its functions to; it never edits TypeScript. It runs under `brace-cms dev`.

## 0.8: Forms (done)

**Goal:** a site can collect contact, sign-up and feedback forms without another service.

| Feature | Taken from | Notes |
|---|---|---|
| Forms and submissions | EmDash forms plugin, Freeform, Contact Mail | Forms defined like collections, with the same field types and validation. A public `POST /api/forms/:slug` stores a submission, which editors read, filter and export as CSV in the admin. Built on the 0.6 hooks, so a hook can forward or reject a submission. |
| Notifications | EmDash forms plugin | An email to chosen addresses on each submission, and an optional auto-reply. Needs an email transport (SMTP) in the config. Webhooks fire too. |
| Spam protection | Contact Mail (Turnstile) | A honeypot field and a rate limit per address by default; Cloudflare Turnstile or hCaptcha optional. |
| Keeping less data | | A per-form retention period after which submissions are deleted, and a "send only, store nothing" option. |

## 0.9: Automations (done)

See the [guide](docs/guide/automations.md). In the admin an automation is edited as JSON, with checks,
a test run and a run log. Only webhook calls are retried.

**Goal:** an admin can make brace-cms react to changes, such as "email the reviewers when an entry
goes into review" or "post to Slack when a post is published", without writing a hook or deploying.

Taken from Directus Flows and Drupal's Rules, cut down. Rules (and ECA, which followed it) showed
what goes wrong: logic hidden in the database, rules that trigger themselves in a loop, and site
builders writing programs in a UI that is worse than code. So an automation is a straight line, one
trigger, then conditions, then a list of actions, with no loops, variables, branches or automations
calling each other. Anything more is a 0.6 hook.

```json
{
  "name": "Notify reviewers",
  "as": "editor",
  "on": { "event": "stage.changed", "collection": "posts" },
  "if": { "stage": { "eq": "in_review" } },
  "do": [
    { "email": { "to": "role:reviewer", "subject": "Review: {{entry.title}}", "text": "{{entry.title}}" } },
    { "webhook": { "url": "https://hooks.slack.com/...", "body": { "text": "{{entry.title}} needs review" } } }
  ]
}
```

| Feature | Taken from | Notes |
|---|---|---|
| Triggers | Directus Flows, Drupal Rules events | Entry created, updated, published, unpublished or deleted; review stage changed; release published; form submitted (0.8); on a schedule (the 0.4 scheduler); and by hand, from a button on an entry. |
| Conditions | PocketBase rules, Directus filters | The 0.6 `where` filter syntax (`eq`, `in`, `contains`, `exists`), plus `changed: ['price']`, the user's role and the site. No new expression language: the API, access rules and automations share one. |
| Actions | Directus operations, Drupal Rules actions | A fixed set built on what is already there: send an email (0.8), call a webhook (with the 0.4 retries and delivery log), set fields, publish or unpublish, move to a review stage, create an entry. Text is filled with `{{entry.title}}`-style placeholders, without logic. |
| Running after the change | | Automations run once the change is committed, in the webhook queue, with retries and a run log in the admin. They can't cancel or alter a save; only `before` hooks (0.6) can. |
| No loops | | Changes an automation makes don't start automations by default, and there is a hard limit on how deep a chain can go. |
| Safe by default | EmDash declared permissions | Each automation runs as a role it names, so access rules apply. Webhook hosts and email addresses must be on an allow-list, like the `network` permission of 0.6, so an automation can't quietly send content anywhere. Every run is in the audit log as the automation. Only admins edit automations. |
| In the config or the admin | | `automations: [...]` in `cms.config.ts`, or made in the admin, stored in SQLite and exportable as the same JSON. Shares the 0.7 decision on how the admin writes back to the config. |
| Test run | | Run an automation against a chosen entry without side effects: shows which conditions matched and what each action would do. |

A first step can ship earlier: emails on review stage changes, as a plain feature. If people then
ask for more triggers and actions, it grows into the above.

## 1.0: Production polish (done)

- Admin themes through CSS variables, with dark mode and a brand colour (SveltyCMS).
- Dashboard: recent changes, drafts waiting for review, scheduled items.
- Comments and tasks on entries (Sanity).
- Edit locking (Payload document locking): while someone has an entry open, others see "Maria is
  editing" and a read-only form, with a button to take over. The lock is kept by a heartbeat and
  lapses a couple of minutes after the editor leaves. API writes check the entry's version
  (`If-Match`), so a stale write is refused instead of overwriting newer content.
- Media folders and tags (Directus, WordPress media plugins): folders are labels on the files,
  so moving a file never changes its URL.
- Machine translation (Strapi, Storyblok): with a DeepL key in the config, a button fills a missing
  locale from another one. The result is marked for review in the translation status of 0.5.
- Media on object storage (Payload storage adapters, Directus, Strapi providers): uploads on
  S3-compatible storage (S3, R2, Backblaze B2, MinIO) instead of disk, for hosts whose disk is
  temporary or tied to one machine. Requests are signed with `node:crypto` (SigV4), so there is no
  SDK to add. Image variants are still cached on local disk. Disk stays the default.
- Deployment: Docker image, Fly.io and Railway guides, and Litestream for continuous SQLite
  replication. With media on object storage, the server keeps no files that aren't backed up.
- A single-file build (SvelteKit's adapter-bun `compile`, PocketBase's single binary), on Node,
  in two steps. The database and uploads stay as files next to the result.
  1. `brace-cms build` writes one `app.mjs`, run with `node app.mjs`. esbuild bundles the
     content model (and whatever it imports), the API and the admin's server code. The output is
     ESM because the admin's server and the CLI use top-level `await`. The admin's ~256 client
     files go in as base64, served by a small handler in the CLI (ETag, immutable caching) before
     requests reach adapter-node, which would otherwise read them from disk. `import.meta.url`
     uses are replaced, since nothing is read relative to the file any more.
  2. `brace-cms build --binary` turns `app.mjs` into one executable with Node's single executable
     applications (SEA), so the server needs no Node install. SEA in Node 24 runs one CommonJS
     script, so a small CommonJS starter reads `app.mjs` with `sea.getAsset()` and imports it as
     a `data:` module; once bundled it imports only `node:` built-ins, `node:sqlite` included.
     `postject` writes the result into a copy of the Node binary. SEA is still experimental in
     Node 24, and binaries for other platforms need that platform's Node and, on Windows and
     macOS, signing.

  Why Node and not Bun: the binary runs the same Node 24 and `node:sqlite` the tests run on.
  Bun's `--compile` is simpler and builds for every platform, but Bun 1.3 can't load
  `node:sqlite`, so it would need a second SQLite layer and tests on a second runtime.

  New dependencies: esbuild (both steps) and postject (`--binary`), as optional peer dependencies
  that `brace-cms build` loads only when it runs, with a message saying what to install. They run
  only on the machine that builds; `npx brace-cms` keeps its three dependencies.

## After 1.0: Performance (done)

**Goal:** a site with 100,000 entries in a collection reads, lists, filters and saves in under
10 ms on a small server, and no request holds up the others for long.

All of brace-cms runs on one thread with a synchronous SQLite, which keeps it simple and makes
single reads take well under a millisecond. The cost is that one slow query stops every other
request. So the work is mostly about making sure nothing reads a whole collection by accident, and
measuring it so it stays that way.

| Item | Notes |
|---|---|
| A benchmark in the repo | `pnpm bench` seeds 1,000, 10,000 and 100,000 entries and times the main API paths: lists, filters, sorting, search, `depth`, reads, creates and saves. Each query's plan is checked too, so a new full scan is caught before it ships. Run before each release, with the results in the docs. |
| Indexes from the config | `index: true` on a field makes an expression index on its JSON value, the way `unique: true` does now, so `where` filters (0.6) and sorting on that field don't scan the collection. Multi-site's `site` and the trash's deleted time become real columns with indexes, since nearly every query filters on them. |
| Paging by cursor | `?after=<cursor>` pages by the last entry seen, so page 5,000 costs the same as page 1. `page` and `limit` stay. The total count becomes optional (`?total=0`), since counting reads every match. |
| Fewer lookups for relations | `depth` up to 3 (0.6) fetches each level's related entries in one query (`WHERE id IN (...)`), not one query per id. Reverse relations read a table of references kept up to date on save, not every entry's JSON. |
| Cheaper writes | `PRAGMA synchronous = NORMAL`, the setting SQLite recommends with WAL: a crash of the process loses nothing, but a power cut can lose the last commits. Documented, and switchable back. A bulk action writes one entry per transaction, with a turn for other requests between; an import checks the whole file before it takes the write lock, and stays all or nothing. |
| Nothing blocks for long | Long jobs (bulk actions, emptying the trash, pruning versions and the audit log) run in small batches that let other requests through. A slow-request log warns about any request over 100 ms, with its slowest statement. |
| HTTP caching | Published reads send an `ETag` and answer `If-None-Match` with 304. Public collections can set a `Cache-Control` max age in the config, so a CDN in front can serve them. |
| The admin calls the API in process | When the `brace-cms` command serves both, the admin's server code calls the API's handler directly instead of over HTTP on the same port. |
| Version history that doesn't grow forever | An optional limit on versions kept per entry, or on their age; published versions are kept. |

## After 1.0: More ways to sign in (done)

**Goal:** sign in with Google, Microsoft, GitHub, Apple or a company's OIDC login, with passkeys
or an emailed link, and accounts for a site's visitors, built into brace-cms the way PocketBase
does it.

What is simple and well understood is written in brace-cms, on `node:crypto`, like the login,
sessions and API keys of 0.2. Where a mistake is easy to make and hard to see, a small library
that does only that job is used instead, as an optional peer dependency loaded only when the
feature is turned on, so the core package keeps its dependencies.

| Feature | Taken from | Notes |
|---|---|---|
| Magic links, password reset and email verification | PocketBase, Payload | A random token, stored hashed, used once, with an expiry, as sessions are. Needs the email transport of 0.8. |
| Social and OIDC sign-in | PocketBase OAuth2, Directus SSO | Google, Microsoft, GitHub, Apple and any OIDC provider (Okta, Keycloak, Authentik, Zitadel). Uses `oauth4webapi` (MIT, no dependencies of its own) for the OAuth and OIDC flows: PKCE, state and nonce checks, and ID token verification. The per-provider settings (endpoints, scopes, how to read the email) are a small table in brace-cms; Apple's signed client secret is made with `node:crypto`. Arctic, which did this before, was deprecated in July 2026. Accounts are matched by verified email; new ones get a default role set in the config, or are refused. |
| Passkeys | EmDash | As a second step after the password or instead of it. Uses `@simplewebauthn/server` to check the binary formats and signatures. |
| Site visitor accounts | PocketBase auth collections, Payload auth collections | Sign-up, login and profiles for visitors (members areas, gated content), in their own table, kept apart from admin users. Access rules can name them. Reuses the login, two-factor, magic link and social sign-in code above. |
| Personal data export and deletion | Directus, WordPress privacy tools | For GDPR requests: export everything stored about a visitor (account, form submissions, orders) as JSON, or delete it. Entries the visitor wrote can be kept with the author removed. Each request is in the audit log. |
| Security review | | Before these ship, a review of all of the login code, the 0.2 parts included. |

Not built in: SAML, because checking signed XML has a long history of security holes even in
mature libraries. Sites that need SAML, or that already use a library such as Better Auth, sign
people in through outside logins (0.6). The login code stays inside brace-cms and is not
published as a library of its own unless it settles and someone asks for it.

## After 1.0: Hardening (done, 0.19)

**Goal:** close the security, concurrency, data-layer, admin and packaging gaps found by the
[2026-12-13 audit](docs/audit.md), following [docs/audit-plan.md](docs/audit-plan.md).

| Phase | Scope | Notes |
|---|---|---|
| Admin type-check (done) | WP-01 | Run `svelte-kit sync && tsc --noEmit` in `pnpm check` and narrow `ApiResult` uses in the admin server handlers. |
| Security & auth (done) | WP-02–WP-09 | Block `access.read` fields in `sort`/`q`, guard prototype keys and MCP route IDs (WP-02, done); scope preview tokens to `{ collection, id, site, exp }` with secret rotation; run per-entry `access.publish` and validation in releases; harden `sharp` (`limitInputPixels`, `coverCrop` clamping, concurrency cap, safe `.tmp` cleanup); fix proxy header parsing (`trustProxy`, `ADDRESS_HEADER`, `crossOrigin`, LRU limiters); harden `brace-auth` (per-IP limits, `/setup` transaction, OAuth dummy hash, token format check, session revocation); add SSRF-safe `safeFetch`; sanitize rich-text embeds, sandbox SVG uploads, add baseline security headers and audit backup downloads. |
| Data layer & schema (done) | WP-10–WP-16 | Add missing `published`, `tree` `parent`, and auxiliary table indexes; batch media/ancestor lookups and run `hideFields` before `populate`; block deleting referenced media (`409`); add monotonic `revision` column for `ETag`/`If-Match` and atomic `PATCH` transactions; offload `VACUUM INTO` backups to a worker thread with retention and self-healing derived tables; fix conditional schema defaults and required `many` relations/uploads; prune versions/webhook deliveries and strip restricted fields from webhooks. |
| CLI & packaging (done) | WP-17–WP-19 | Make `sharp` an optional peer dependency, guard S3 scaffold config, add `--host`/`HOST`, fix env/error handling; add graceful `SIGINT`/`SIGTERM` shutdown and timer teardown on `cms.close()`; harden `build --binary`. |
| Admin UX, RTL & a11y (done; WP-24, splitting the big components, was optional and is not needed) | WP-20–WP-24 | Fix editing data-loss bugs (`RichTextEditor` read-only, `use:enhance` errors, autosave issues/retry, initial lock state); switch `ui/` components to logical CSS for Arabic RTL; localize schema validation messages (`en`/`bg`/`ar`); fix keyboard focal-point picker, `<summary>` buttons, roving `tabindex`, `AlertDialog` confirmations and Svelte warnings. |
| Tests, benchmarks & CI (done) | WP-25–WP-27 | Add Vitest coverage for `cli.ts`, replace wall-clock sleeps, run `bench.ts` against a file-backed WAL database with concurrent/auth/publish workloads, and add linting/formatting. |

## After 1.0: Shop (done, 0.40)

**Goal:** a small shop, such as a few dozen products, digital goods or a studio's prints, sold
from a brace-cms site without a separate commerce service. Not a full commerce engine: sites that
need one use Medusa, Saleor, Vendure or Shopify.

Built into core, behind `config.shop`, rather than as a separate package on the hooks and custom
endpoints of 0.6: it needs synchronous SQLite transactions that take stock and make an order at once, tables of
its own (checkouts and reservations), the audit log, the email of 0.8 and the site visitor accounts above, which
the module API cannot give a package. Card data never reaches brace-cms. Built in steps from 0.34 (the money field) to 0.39,
and reviewed for security, with its findings fixed, in 0.40; see [the guide](docs/guide/shop.md) and
[its security section](docs/guide/security.md#the-shop).

| Feature | Taken from | Notes |
|---|---|---|
| Money field (done) | Payload ecommerce plugin, Saleor | `type: 'money'` in core, useful without the shop: an integer amount in the smallest unit (cents) and a currency code, never a decimal. Formatted per locale in the admin and by helpers. |
| Products (done) | Payload ecommerce plugin, Shopify | `productFields()` gives a ready-made group: price, SKU, stock, and variants (such as size and colour), each with its own price, SKU and stock. Products are an ordinary collection, with drafts, versions, media and access rules. |
| Hosted checkout (done) | Stripe Checkout | `POST /api/shop/checkout` with a list of products and quantities. Prices are read from the database, never from the request. Opens a Stripe Checkout session; Stripe handles cards, 3-D Secure, Apple Pay and Google Pay, so the site stays at the lowest PCI level. Guest checkout, or as a signed-in visitor. |
| Stock that can't be oversold (done) | | Stock is reserved in one SQLite transaction when checkout starts, and released when the session expires or is cancelled. The webhook takes it when the order is paid and records what it took, which cancelling puts back once. |
| Orders (done) | Payload ecommerce plugin, Medusa | A collection, created only from Stripe's signed webhook, never from the browser's redirect back. States: paid, fulfilled, refunded, cancelled. Refunds are started in the admin and made through Stripe, and every change is in the audit log. A confirmation email to the customer and a notice to chosen addresses; webhooks fire for fulfilment services. |
| Tax and shipping (done: left to Stripe) | Stripe Tax | Left to the payment provider: Stripe Tax and Stripe's shipping options, set per product or per checkout. No tax tables of our own. |
| Security review (done) | | Before it ships, as with sign-in: a bug here can cost real money. Its findings were fixed before 0.40 (refunds go to the checkout's own payment, a cancel restocks once from a record of what was taken, webhooks get no order data, tighter caps for IPv6 networks), and the rules are in the security guide. |
| Core enablers (not needed for the shop) | | Row-level `where` filters from `access.read/update/delete` (`S1`) and `ctx.transaction` / caller-scoped endpoints (`S2`). The shop, being in core, uses its own transactions and matches a visitor's orders by their id itself; both stay open for modules. |

Not in the first version: carts kept on the server, discount codes, subscriptions (not covered:
a checkout is one payment), several currencies at once, marketplaces, our own invoice numbering, and providers
other than Stripe.
Mollie, PayPal and others can come later behind a small adapter. Each site stays responsible for
its legal duties, such as consumer withdrawal rights, invoices and keeping order records.

## After 1.0: Cache invalidation (done, 0.22)

**Goal:** a CDN or reverse proxy in front of a public collection (the `cache` setting from the
performance phase) never serves a stale entry after an editor publishes. Today a published change
can wait up to `maxAge` to show; this closes that gap.

brace-cms has no response cache of its own, only image variants on disk, so this is about telling
what sits in front of it. An in-process cache is not planned: SQLite reads are fast, and a second
cache brings its own invalidation bugs.

| Feature | Taken from | Notes |
|---|---|---|
| Cache tags on responses | Cloudflare Cache-Tag, Fastly and Varnish surrogate keys | Reads send `Cache-Tag` and `Surrogate-Key` headers: `collection:posts`, `entry:posts:<id>`, plus the tags of the entries a response embeds with `depth` or references. Purging by tag avoids guessing URLs. Only on responses that are cacheable in public. |
| Purge on change | Contentful, Sanity webhooks | Publish, unpublish, delete, restore, scheduled publishing, and changes to singletons, redirects and locales send a purge to the configured target. It runs after the commit, in the webhook queue, with its retries and delivery log, and never blocks or fails a save. A change to an entry also purges the entries that embed it. |
| Purge providers | | `cache: { purge: ... }` in the config: Cloudflare, Fastly, or a plain URL with a header and a body template for anything else. Needs headers on outgoing calls (checked against the webhooks first). Credentials come from environment variables, never the database. |
| Also an automation action | Directus operations | `purge` as an action of 0.9, so a site can purge extra tags on its own triggers. |
| Purge from the admin | WordPress cache plugins | A "Purge cache" button per collection and one for everything, in the audit log, for admins and a named role. |
| Docs | | The caching section of the API guide explains tags, which changes purge what, and how to set up each provider. |

Not in the first version: a purge that waits for the CDN's confirmation, purging browser caches,
and caching of authenticated reads.

## After 1.0: Feature flags and settings (done, 0.41)

**Goal:** switch a banner, a checkout or a beta section on and off, and change non-secret
per-environment values such as the public site URL or a "from" address, from the admin without a
deploy. Deliberately small. Targeting, percentage rollouts and per-user rules are what Unleash,
GrowthBook, Flagsmith and OpenFeature are for, and a site that needs them should use one.

| Feature | Taken from | Notes |
|---|---|---|
| Flags and settings in one system collection | Payload globals | A built-in collection, not a new subsystem, so they get roles, the audit log, versions, webhooks, automations and MCP for free. Fields: key, description, type, value, enabled, `public`, and an optional per-site or per-locale override (multi-site, 0.5). A flag is a boolean setting; a variable is a string, number or JSON one. |
| Types | | Boolean, string, number and JSON, with typed reads. |
| Never secrets | | Passwords, API keys and tokens don't go here (see "Secrets in the database" under not planned). The admin warns when a key or value looks like one, and the docs point to the host's secret store. Values needed before the database opens (`CMS_DB`, `PORT`) or at startup (storage, sign-in) stay environment variables. |
| Reading | OpenFeature | `GET /api/flags` returns one small document of the flags and settings the caller may see. The client and `typegen` give typed accessors, so `flags.newCheckout` is checked when the site builds. |
| Names don't leak | | A flag or setting is readable without a token only if marked `public`; the rest need an API key. An unreleased feature's name is not published by accident. |
| Changes show at once | | The flags endpoint has a short max age and is purged on every change by the cache invalidation above, so a flag flipped during an incident takes effect in seconds. This is why this phase follows that one. |
| Admin | LaunchDarkly, Unleash | A list with a toggle per flag, a confirmation before changing one marked "production", the last change from the audit log, and a stale-flag warning for flags not read for a set time. Only admins and a named role can edit. |
| Config and export | | `flags: [...]` in `cms.config.ts` for defaults, with the admin's value on top, exportable as JSON like automations. Shares the 0.7 decision on how the admin writes back to the config. A database restored into another environment brings that environment's values along, so the docs say to review them after a restore. |

Not in the first version: targeting by user, role or country, percentage rollouts (if added later,
a stable hash of a key the caller supplies), scheduled flips, and a flag history beyond the
versions and audit log.

**Status:** done. The flags are built: the config and the system collection, `GET /api/flags`, typed reads, the
Flags tab and the export. The settings are two string flags that brace-cms applies itself, `emailFrom` (the sender of
its mail) and `siteUrl` (the address in its sign-in mails' links), which replace `email.from` and `url` when set in the
admin. A string, number or JSON flag of any other key is still only read by the site. Not applied: `url` where a sign-in
provider's registered callback must match, and anything needed before the database opens.

## After 1.0: Environment checks (done, 0.30)

**Goal:** with QA, QA2, staging and production, know what an instance needs, whether it has it, and
how it differs from another, without storing a single secret in the CMS. Environment variables stay
where the host keeps them; the CMS only checks and reports.

| Feature | Taken from | Notes |
|---|---|---|
| Declared variables | t3-env, envalid | `env: { S3_SECRET: { secret: true, required: true }, PUBLIC_URL: { type: 'url' } }` in `cms.config.ts`: each variable's type, whether it is required, and whether it is a secret. The built-in ones (`CMS_DB`, `PORT`, the storage and sign-in variables) are declared by the core, and plugins declare theirs. |
| A check at boot | | The server validates them before it starts and fails with one message listing everything missing or malformed, instead of failing later one at a time. |
| `brace-cms doctor` | | The same check on demand, plus the other things that go wrong on a new host: the database path is writable, the storage and email transports connect, a webhook or purge target answers. Exit code for CI and deploy scripts. |
| Environment page | | A read-only admin page for admins: each variable, whether it is set, and its value if it is not a secret. A secret shows only "set" or "missing", never the value or its length. |
| Comparing environments | | `brace-cms config diff <url-a> <url-b>` compares two instances' declared variable names, non-secret values and settings (above), so drift between staging and production shows before a release. Values of secrets are never read. |

Not in the first version: editing environment variables from the admin, which would need the host's
API, and syncing content between environments (see not planned).

## After 1.0: AI assistance (done, 0.33)

**Goal:** editors get help from an AI model while they write, without anyone hosting a central
service. Each site brings its own model: a cloud provider with the operator's key, or a local one
(Ollama, LM Studio, vLLM) so content never leaves the server. Outside assistants already work
through the MCP server (0.6); this puts the help inside the admin.

Every answer is a suggestion in the form. Nothing is saved or published until the editor saves
through the usual path, so `access.create`, `update`, validation and relation checks apply as they
do today.

| Feature | Taken from | Notes |
|---|---|---|
| Your own model | Strapi AI, Directus AI, WordPress AI plugins | `ai: { provider: 'openai-compatible' \| 'anthropic', model, baseUrl, apiKey, roles, limits, timeout }` in the config. The key comes from the environment and never reaches the browser. Without `ai`, the AI buttons are hidden and the endpoints answer 404. Calls refuse redirects and time out. |
| What the model sees | | Only what the editor posted from the form, never stored entries. Fields the editor can't read (`access.read`, `hideFields`) and fields marked `ai: false` are left out at any depth. Entry text is passed as data, not instructions. |
| What comes back | | Checked against the collection's fields like any save: unknown keys, `__proto__` and `constructor` are ignored, rich text arrives as HTML and is cleaned into the stored tree, and values that fail validation are dropped and listed. |
| Suggest SEO | Yoast, EmDash SEO plugins | A button in the `seoFields()` group fills the title and description from the entry's text, within their length hints. |
| Alt text | WordPress AI alt text plugins | A "Suggest" button next to the alt text in the media library. Images are scaled down first, under the same pixel and byte limits as image variants (0.3). |
| Draft new entries | Sanity AI Assist, Strapi AI | On a new entry, the editor describes what they want and the model fills the empty fields. What the editor typed is kept. Relations, uploads and slugs are left to the editor (slugs are made from the title on save, as now). |
| Who may use it | | Signed-in users only, optionally narrowed by `ai.roles`. Not API keys: scripts and outside assistants use the MCP server with their own model, and a leaked key can't run up the operator's bill. |
| Usage limits | | Requests per user per minute and per day, counted in memory (they reset on restart). The defaults are 10 a minute and 200 a day, or `ai.limits` from the config. |
| General settings page | Directus project settings, WordPress Settings | A new Settings page in the admin, for admins, for site-wide values stored in the database. It starts with the AI defaults (per minute, per day), shown with the config's value as the starting point, and can take other global settings later (such as "require two-factor", now on the Users page). |
| Limits per user | | On the Users page, an admin can set each user's own per-minute and per-day limit, or turn AI off for that user. A user with no values of their own gets the defaults from the Settings page. Each change goes in the audit log. |
| Audit log | | Each AI call is logged with the user, the feature, the collection and the tokens used, never the content. |
| Docs | | A guide with examples for OpenAI, Anthropic and Ollama, what is and isn't sent, and the limits. |

**Status:** every row above is built, with two differences from the notes: a draft's rich text arrives as plain
paragraphs (the model is asked for text, not HTML), and the settings page is the AI tab of the Configuration section
(`/configuration/ai`), which already holds the cache, flags and environment, so it takes other global settings later
as tabs. In the admin: a **Suggest with AI** button in the `seoFields()` group, a **Draft with AI** panel on a new
entry, **Suggest alt text** in the details of an image, the AI tab (provider, model, host, key variable and whether it
is set, roles, limits) and per-user limits on the Users page. See the [guide](docs/guide/ai.md).

Not in the first version: bulk "fill what is missing" (alt text, SEO, translations), a style check
at the review stage, spam scoring for form submissions, translation drafts, a chat panel in the
admin built on the MCP tools, and search by meaning (embeddings).

## After 1.0: Your own screens beside the admin (links done, 0.52; the rest planned)

**Goal:** a company that uses brace-cms and also has APIs and admin screens of its own keeps them in its
own app, and its people still move between the two as one tool. The admin links to the company's screens,
and later frames them, but never runs the company's code.

The company's code stays outside for three reasons. The `ctx` of a hook or endpoint skips roles and access
rules, so every route added there has to apply them by hand. A module shares the process and can't have
tables or transactions of its own, which is why the shop went into core. And an API for screens would make
the admin's components a public contract before they have settled.

Most of this works already: `createCms` runs brace-cms
[inside the company's app](docs/guide/deployment.md#inside-your-own-app), with its routes next to `/api` on
one origin and a database of its own; its screens ask `GET /api/auth/me` with the session cookie who is
signed in; OIDC and outside logins (`auth.resolveUser`) share the company's login; API keys, the typed
client and webhooks reach the content. Hooks, modules and custom endpoints stay the place for code that
runs because content changed. The way from the admin to those screens is [`admin.links`](docs/guide/integration.md#links-from-the-admin-to-your-screens).

| Feature | Taken from | Notes |
|---|---|---|
| Links in the admin's navigation (done) | Directus module bar links, WordPress `add_menu_page` | `admin.links` in the config: a label (per locale), an address (`url`), the roles that see it and whether it opens in a new tab. The address is a path on the same origin or an `https:` URL; `defineConfig` refuses anything else, such as `javascript:`. brace-cms never calls the address. Hiding a link from a role protects nothing: the company's app checks the caller itself. |
| A framed page | Contentful apps, Storyblok tool plugins | Only if links prove too thin. A link with `frame: true` opens under the admin's header and navigation, in a sandboxed `<iframe>` whose origin is listed in the config (and in `frame-src`). The frame gets a token that lasts minutes and is scoped to that link, the user and the site, which the company's server exchanges for who the user is and nothing else. It can't read or write content; that takes an API key. |
| Pages described as data | EmDash plugin admin pages | A list, a table or a form described as JSON, drawn by the admin's own components and fed by a custom endpoint. Comes with the plugin API (see "Not planned" below), not before it. |

Not planned: the company's own components or scripts inside the admin (Payload's custom components,
Strapi's admin plugins). They would tie every site to the admin's internals and make each release of the
admin a breaking one.

## After 1.0: Integration guide (done)

**Goal:** someone who already has an app or a site finds on one page how brace-cms fits into it. Today the
answer is spread over the last section of the deployment guide ("Inside your own app", about twenty lines),
getting started, the types guide, the CORS section and the store example, and getting started does not point to
any of it.

| Item | Notes |
|---|---|
| Which way to choose | The three ways to add brace-cms to something that exists: its own process beside the app, inside a Node app with `createCms`, or a separate server that a site on another host only reads. When each fits and what each costs. |
| Inside a Node app | `createCms` from `@brace-cms/cms/server` and its options, with a complete example each for `node:http`, Express and Hono. What the host app must leave to it: `/api`, `/uploads` and the root for the admin, none of which moves under a prefix. With Hono only the API mounts, the admin is a Node handler, and one admin runs in a process. Starting and stopping with the host app. |
| Beside an app | Its own port or host name, what a proxy must send to it, and `trustProxy`, `url` and `cors.origins` for that setup. |
| Reading content from a site | A recipe each for SvelteKit, Next.js, Nuxt and Angular, taken from `examples/store`: the typed client, public reads and API keys, `depth`, rich text with `renderRichText`, images, preview links and a rebuild on a webhook. |
| Sign-in next to the app's own | How the admin's session and a visitor's sign-in sit beside the host app's sessions and cookies, and where outside logins (`auth.resolveUser`) join the two. |
| In the repository | `docs/guide/integration.md`. Getting started, the package README's "In your own app" and the deployment guide link to it, and the deployment guide's section becomes a short pointer. `llms.txt` gets the same facts. |
| On the documentation site | `integration` joins the guides' reading order in `apps/site/src/lib/guides.ts`, after getting started, so the page is at `/docs/integration/` with its place in the menu and the sitemap, and the home page links to it. |

Not part of this: mounting the API and the admin under a prefix, and more than one admin in a process. The guide
states both limits as they are. See the [guide](docs/guide/integration.md).

## Bugs found by the end-to-end tests

The Playwright tests of the admin (`apps/admin/e2e`, run with `pnpm build` then `pnpm e2e`) found five
bugs and two smaller problems. All are fixed, and each has an ordinary test that keeps it fixed.

---

## Not planned (for now)

| Feature | Why not |
|---|---|
| Databases other than SQLite | SQLite is the point. An adapter layer would double the work (SveltyCMS supports four). |
| GraphQL | REST with filters and generated types covers most needs. Could come after 1.0 as an optional layer. |
| Multi-tenancy, SCIM | Enterprise features, each a project of its own. SAML sign-in is possible through a login proxy and outside logins (0.6). Multi-site (0.5) covers one organisation's several sites; for separate customers, run one instance and one database each. |
| Secrets in the database | Passwords, API keys and tokens would end up in backups, Litestream copies, a production database restored into QA, versions, the audit log, the API, MCP and webhook payloads. The host's secret store (Docker, Fly, Render, Kubernetes) is the better place, with rotation and access policies. Encrypting with a master key kept outside the database would protect backups but not a compromised server, and still needs one environment variable; it could come later as write-only fields if asked for. |
| Content environments (Contentful) | A database copy (`brace-cms backup` plus `--db`) covers most cases. |
| A plugin marketplace | Hooks, custom endpoints and declared permissions first (0.6); a plugin API only once they have settled. |
| Real-time co-editing (Sanity) | Too large for now. Version history and autosave cover the risk of overwriting someone's work. |

## How this tests BraceML

Each phase uses template patterns the earlier ones didn't:

| Phase | BraceML patterns |
|---|---|
| 0.2 | Forms with `use:enhance`, auth layouts, guarded routes |
| 0.3 | Recursive field components (blocks, groups, arrays); `animate:` and drag-and-drop in keyed `each`; `{@attach}` for the rich text editor; `await` for uploads |
| 0.4 | Side-by-side diffs; iframes and `postMessage`; long `if`/`else if` chains for the status of each entry |
| 0.5 | Locale tabs, right-to-left text inside the same form, many `class:` directives; a site switcher held in layout state |
| 0.7 | The builder: deeply nested snippets and dynamic components |

Bugs found go to [BUGS.md](BUGS.md) and then into braceml's `spec/fixtures`.
