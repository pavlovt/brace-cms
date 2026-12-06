# How brace-cms compares

A comparison of brace-cms with the CMSs it takes ideas from. It's meant to help you decide
whether brace-cms fits, and to explain the choices in the [roadmap](../ROADMAP.md).

> Written in November 2026 from public documentation and READMEs, without hands-on testing of
> every product. These products change quickly, and some features are only in paid plans. Check
> each product's own documentation before relying on a row. Corrections are welcome.

**Legend:** ✓ built in · ~ partly, through a plugin, or on paid plans only · — not available ·
**0.x** planned for that brace-cms release (see the roadmap)

## At a glance

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity | EmDash |
|---|---|---|---|---|---|---|---|---|---|
| **License** | MIT | MIT | MIT (some features need a paid plan) | Proprietary SaaS | Business Source License | MIT | Business Source License | Studio MIT; data hosted by Sanity | MIT |
| **Self-hosted** | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ | Studio only | ✓ |
| **Built with** | Node, Hono, SvelteKit | Node, Next.js, React | Node, Koa, React | — | SvelteKit | Go | Node, Vue | React (Studio) | Astro (one app for site, admin and API) |
| **Database** | SQLite | MongoDB, PostgreSQL, SQLite | SQLite, PostgreSQL, MySQL/MariaDB | Hosted | MongoDB, PostgreSQL, SQLite, MariaDB | SQLite | Most SQL databases | Hosted (Content Lake) | SQLite, libSQL, PostgreSQL, Cloudflare D1 |
| **Deploys as** | One npm package, one process | Part of a Next.js app | Node app | Hosted service | SvelteKit app | One binary | Node app or Docker | Hosted, plus a Studio you deploy | Part of an Astro site, on Node or Cloudflare Workers |
| **Schema defined in** | TypeScript | TypeScript | Admin UI (writes JSON files) | Web app or API | TypeScript or admin UI | Admin UI or migrations | Admin UI (database first) | TypeScript | Admin UI (or seed files) |

**Where brace-cms fits:** a small site or app that wants a typed content model and an admin, with
nothing to run but one Node process and one SQLite file, under a permissive license.

**Pick something else if you need:** several databases or a large existing SQL schema
(Directus), a content platform for a large editorial team (Contentful, Sanity), a CMS built into
a Next.js app (Payload), a WordPress-style site with an admin plugin directory, built into an Astro
site (EmDash), or GraphQL today (most of the others).

## Content modelling

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity | EmDash |
|---|---|---|---|---|---|---|---|---|---|
| Schema as code | ✓ | ✓ | ~ (generated files) | ~ (migrations) | ✓ | ~ (migrations) | ~ (snapshots) | ✓ | ~ (seed files) |
| Visual schema builder | ✓ (development only) | — | ✓ | ✓ | ✓ | ✓ | ✓ | — | ✓ |
| References between entries | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Rich text as structured data | ✓ | ✓ (Lexical) | ✓ (blocks editor) | ✓ | ✓ | — (HTML) | ~ | ✓ (Portable Text) | ✓ (Portable Text) |
| Blocks / page builder | ✓ | ✓ | ✓ (dynamic zones) | ~ | ✓ | — | ~ | ✓ | ✓ |
| Nested groups and repeaters | ✓ | ✓ | ✓ (components) | ~ | ✓ | ~ (JSON) | ✓ | ✓ | ✓ (repeaters) |
| Singletons (site settings) | ✓ | ✓ (globals) | ✓ (single types) | ~ | ✓ | — | ✓ | ✓ | ? |
| Custom validation | ✓ | ✓ | ✓ | ✓ | ✓ | ~ (hooks) | ✓ | ✓ | ✓ (rules and hooks) |
| Forms and submissions | ✓ | ✓ (plugin) | ? | ? | ? | ? | ~ | ? | ✓ (plugin) |
| Media library and image transforms | ✓ | ✓ | ✓ | ✓ | ✓ | ~ (thumbnails) | ✓ | ✓ | ✓ |
| Per-field localisation | 0.5 | ✓ | ~ (per entry) | ✓ | ✓ | — | ✓ | ~ (plugins) | ~ (per entry, shared fields synced) |

## Editorial workflow

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity | EmDash |
|---|---|---|---|---|---|---|---|---|---|
| Drafts and publishing | ✓ | ✓ | ✓ | ✓ | ✓ | — | ~ (status field) | ✓ | ✓ |
| Version history and restore | ✓ | ✓ | ~ | ✓ | ? | — | ✓ | ✓ | ✓ |
| Autosave | ✓ | ✓ | — | ✓ | ? | — | — | ✓ | ? |
| Preview links | ✓ | ✓ | ✓ | ✓ | ? | — | ~ | ✓ | ✓ |
| Live / visual preview | ✓ | ✓ | ~ | ~ | ? | — | ~ | ✓ | ? |
| Scheduled publishing | ✓ | ✓ | ~ | ✓ | ? | — | ~ (flows) | ✓ | ✓ |
| Releases (publish a group together) | ✓ | — | ✓ | ~ | ? | — | — | ✓ | ? |
| Review workflow | ✓ | — | ~ | ~ | ? | — | ~ (flows) | ~ | ~ (contributors need approval) |
| Automations set up in the admin | 0.9 | — (hooks in code) | — | ~ (through apps and webhooks) | ? | — (hooks in code) | ✓ (flows) | — (functions in code) | ? |
| Comments and tasks | 1.0 | — | — | ✓ | — | — | ~ | ✓ | — |
| Real-time co-editing | — | — | — | ~ | — | — | — | ✓ | ? |

`?` means we couldn't confirm it from the public README or documentation.

## Access and security

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity | EmDash |
|---|---|---|---|---|---|---|---|---|---|
| Admin login | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (passkeys, magic links) |
| Two-factor login | ✓ | ? | ? | ? | ? | ~ (emailed code) | ✓ | ? | ? |
| First-run installer | ✓ | ~ | ✓ | — | ✓ | ✓ | ✓ | — | ✓ |
| API keys | ✓ | ✓ | ✓ | ✓ | ✓ | ~ | ✓ | ✓ | ~ (OAuth for scripts and MCP) |
| Roles | ✓ | ✓ (as code) | ✓ | ✓ | ✓ | ~ (rules) | ✓ | ✓ | ~ (five fixed levels) |
| Field-level permissions | ✓ | ✓ | ~ | ~ | ✓ | ~ | ✓ | ~ | ? |
| Single sign-on (SAML, OIDC) | ✓ (outside logins); OIDC after 1.0 | ~ | ~ | ~ | ✓ | ~ (OAuth2) | ✓ | ~ | ~ (OAuth, Cloudflare Access) |
| Audit log | ✓ | ~ | ~ | ~ | ? | ~ (logs) | ✓ | ✓ | ? |
| Backups from the admin | ✓ | — | — | n/a | ? | ✓ | — | n/a | ? |

## API and developer experience

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity | EmDash |
|---|---|---|---|---|---|---|---|---|---|
| REST | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ~ (GROQ over HTTP) | ✓ |
| GraphQL | — | ✓ | ✓ | ✓ | ✓ | — | ✓ | ✓ | — |
| Filtering | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (GROQ) | ? |
| Full-text search | ✓ | ~ (plugin) | ~ | ✓ | ? | ~ | ✓ | ✓ | ✓ (SQLite and D1 only) |
| Generated TypeScript types | ✓ | ✓ | ✓ | ~ | ✓ | ~ (community) | ~ | ✓ | ✓ |
| Hooks / server-side logic | ✓ | ✓ | ✓ | ~ (functions) | ✓ | ✓ | ✓ (flows) | ~ (functions) | ✓ (plugins) |
| Realtime updates | ✓ | — | — | — | ? | ✓ | ✓ | ✓ | ? |
| Webhooks | ✓ | ~ (hooks) | ✓ | ✓ | ? | ~ (hooks) | ✓ | ✓ | ~ (plugins) |
| OpenAPI description | ✓ | ~ (plugin) | ~ (plugin) | — | ? | — | ✓ | — | ? |

## What brace-cms takes from each

| From | Taken | Left out |
|---|---|---|
| **Payload** | TypeScript config as the source of truth; access and hooks as functions; blocks; versions, autosave, live preview; generated types | Living inside a Next.js app; a choice of databases |
| **Strapi** | A visual builder that writes the config; draft and publish; Releases; API tokens; review stages | A plugin marketplace before 1.0 |
| **Contentful** | References and the "used in" view; separate published and preview content; scheduled publishing; webhooks | Hosted-only; content environments (a database copy does the job) |
| **SveltyCMS** | Typed field widgets; per-field localisation and access; first-run installer; themes. Ideas only, because of its license | Four databases; SAML/SCIM; multi-tenancy |
| **PocketBase** | One process, one SQLite file; built-in auth; rule-based access; realtime; backups from the admin | Go; collections that live only in the database |
| **Directus** | Fine-grained permissions; revisions on every change; audit log; flows, cut down to automations without branches | Wrapping any existing SQL database |
| **Sanity** | Rich text as structured data; content releases; comments and tasks | Hosted storage; real-time co-editing (for now) |
| **EmDash** | Hook order, timeouts and error policies; permissions that hooks and endpoints declare; embed, tags and SEO fields from its plugins (all 0.6); forms. Plugin pages described as data and an MCP server are ideas for later | Astro and Cloudflare Workers; a choice of databases; a schema that lives in the database |

## What brace-cms does differently

1. **One npm package, one process, one file.** `npx brace-cms` runs the API and the admin. All the
   content is one SQLite file, which you back up or move by copying it.
2. **Schema changes need no migrations.** Entries are stored as JSON documents, so adding a field
   or a collection is a config change. Renames move data in a single command.
3. **MIT, all of it.** No paid tier and no feature gates. SveltyCMS and Directus are under the
   Business Source License; Strapi and Contentful keep some features for paid plans.
4. **The admin is written in BraceML,** which also makes brace-cms a large test of BraceML.

The trade-offs: no GraphQL, one database engine, and a young project. Login, API keys and drafts
arrived in 0.2, roles in 0.4.3, and access rules per collection and field in 0.4.4.
