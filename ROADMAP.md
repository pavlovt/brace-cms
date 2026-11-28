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

## 0.5: Localisation, multi-site and permissions

**Goal:** multilingual sites, several sites from one install, and teams with different roles.

Locales and sites are both dimensions of an entry, so they share one design: a query parameter
on the API, a switcher in the admin, and access rules that can name them.

| Feature | Taken from | Notes |
|---|---|---|
| Per-field localisation | Payload `localized: true`, SveltyCMS, Contentful | Marked per field; values stored per locale in the entry JSON. API: `?locale=bg&fallback=en`. Kept separate from the admin's Paraglide translations. |
| Locale tabs and translation status in the editor | Contentful, Strapi | Shows which locales are missing or out of date. |
| Multi-site | Payload multi-tenant plugin, Directus, Storyblok spaces | Sites listed in the config, each with its own domain, locales and settings singletons. A collection is per site or shared; per-site entries carry a `site` value. API: `?site=shop`, or picked from the request's host. A site switcher in the admin. One organisation's sites, not isolation between customers (see multi-tenancy below). |
| Roles | Directus, Strapi | Admin, editor and author by default, plus custom roles. |
| Review workflow (optional) | Strapi review workflows | Stages such as draft, in review and approved, with the roles that can move entries between them. |
| Access rules per collection and per field | Payload access functions, PocketBase rule expressions, SveltyCMS | Functions in the config: `access: { update: ({ user, doc }) => doc.author === user.id }`. Field-level read and update. Rules see the site, so an editor can be limited to one site. |
| Audit log | Directus activity | Who changed what, when, from where. |

## 0.6: Developer experience

**Goal:** brace-cms is pleasant to build a site on.

| Feature | Taken from | Notes |
|---|---|---|
| Generated TypeScript types and a typed client | Payload `generate:types` | `brace-cms types` writes the types; `brace-cms/client` gives `cms.posts.list({ where })` with checked fields. |
| Filtering | Payload `where`, Directus filter | `?where[category][eq]=news`, `in`, `lt`, `contains`, `exists`; field selection; relation depth up to 3. |
| Full-text search | | SQLite FTS5, kept up to date by triggers. Cheap, fast, and no search server. |
| Reverse relations ("used in") | Contentful, Sanity references | Which entries point to this one. Also blocks deleting an entry that is still referenced, unless forced. |
| Hooks and custom endpoints | Payload hooks, PocketBase | `beforeChange`, `afterChange` and `afterDelete` in the config; extra Hono routes. |
| Realtime | PocketBase, Directus | Server-sent events for changes to a collection or entry. |
| OpenAPI document | Strapi documentation plugin | Generated from the config, at `/api/openapi.json`. |
| Use as a library | Payload | Mount the API and admin in an existing Node or Hono app, not only through the CLI. |
| Import, export and seeding | | `brace-cms export` and `import` as JSON; seed files for development. |
| Field renames | | Renaming a field in the config moves the stored data, with a confirmation step. JSON storage makes this a data change, not a schema migration. |

## 0.7: Visual content-type builder

| Feature | Taken from | Notes |
|---|---|---|
| Build collections and fields in the admin | Strapi Content-Type Builder, SveltyCMS | Writes the same config that you'd write by hand. Development mode only, as in Strapi. |

**Decision needed first:** how the builder writes back to `cms.config.ts`. One option is to keep the
model in `cms.schema.json`, which the TypeScript config imports and can extend with functions. The
other is to edit the TypeScript file with a code transformer. JSON is safer; editing the
TypeScript keeps one file.

## 1.0: Production polish

- Admin themes through CSS variables, with dark mode and a brand colour (SveltyCMS).
- Dashboard: recent changes, drafts waiting for review, scheduled items.
- Comments and tasks on entries (Sanity).
- Deployment: Docker image, Fly.io and Railway guides, and Litestream for continuous SQLite
  replication.

---

## Not planned (for now)

| Feature | Why not |
|---|---|
| Databases other than SQLite | SQLite is the point. An adapter layer would double the work (SveltyCMS supports four). |
| GraphQL | REST with filters and generated types covers most needs. Could come after 1.0 as an optional layer. |
| Multi-tenancy, SAML/SCIM | Enterprise features, each a project of its own. Multi-site (0.5) covers one organisation's several sites; for separate customers, run one instance and one database each. |
| Content environments (Contentful) | A database copy (`brace-cms backup` plus `--db`) covers most cases. |
| A plugin marketplace | Hooks and custom endpoints first; a plugin API only once they have settled. |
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
