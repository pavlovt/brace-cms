# How brace-cms compares

A comparison of brace-cms with the CMSs it takes ideas from. It's meant to help you decide
whether brace-cms fits, and to explain the choices in the [roadmap](../ROADMAP.md).

> Written in November 2026 from public documentation and READMEs, without hands-on testing of
> every product. These products change quickly, and some features are only in paid plans. Check
> each product's own documentation before relying on a row. Corrections are welcome.

**Legend:** ✓ built in · ~ partly, through a plugin, or on paid plans only · — not available ·
**0.x** planned for that brace-cms release (see the roadmap)

## At a glance

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity |
|---|---|---|---|---|---|---|---|---|
| **License** | MIT | MIT | MIT (some features need a paid plan) | Proprietary SaaS | Business Source License | MIT | Business Source License | Studio MIT; data hosted by Sanity |
| **Self-hosted** | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ | Studio only |
| **Built with** | Node, Hono, SvelteKit | Node, Next.js, React | Node, Koa, React | — | SvelteKit | Go | Node, Vue | React (Studio) |
| **Database** | SQLite | MongoDB, PostgreSQL, SQLite | SQLite, PostgreSQL, MySQL/MariaDB | Hosted | MongoDB, PostgreSQL, SQLite, MariaDB | SQLite | Most SQL databases | Hosted (Content Lake) |
| **Deploys as** | One npm package, one process | Part of a Next.js app | Node app | Hosted service | SvelteKit app | One binary | Node app or Docker | Hosted, plus a Studio you deploy |
| **Schema defined in** | TypeScript | TypeScript | Admin UI (writes JSON files) | Web app or API | TypeScript or admin UI | Admin UI or migrations | Admin UI (database first) | TypeScript |

**Where brace-cms fits:** a small site or app that wants a typed content model and an admin, with
nothing to run but one Node process and one SQLite file, under a permissive license.

**Pick something else if you need:** several databases or a large existing SQL schema
(Directus), a content platform for a large editorial team (Contentful, Sanity), a CMS built into
a Next.js app (Payload), or GraphQL today (most of the others).

## Content modelling

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity |
|---|---|---|---|---|---|---|---|---|
| Schema as code | ✓ | ✓ | ~ (generated files) | ~ (migrations) | ✓ | ~ (migrations) | ~ (snapshots) | ✓ |
| Visual schema builder | 0.7 | — | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| References between entries | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Rich text as structured data | 0.3 | ✓ (Lexical) | ✓ (blocks editor) | ✓ | ✓ | — (HTML) | ~ | ✓ (Portable Text) |
| Blocks / page builder | 0.3 | ✓ | ✓ (dynamic zones) | ~ | ✓ | — | ~ | ✓ |
| Nested groups and repeaters | 0.3 | ✓ | ✓ (components) | ~ | ✓ | ~ (JSON) | ✓ | ✓ |
| Singletons (site settings) | 0.3 | ✓ (globals) | ✓ (single types) | ~ | ✓ | — | ✓ | ✓ |
| Custom validation | 0.3 | ✓ | ✓ | ✓ | ✓ | ~ (hooks) | ✓ | ✓ |
| Media library and image transforms | 0.3 | ✓ | ✓ | ✓ | ✓ | ~ (thumbnails) | ✓ | ✓ |
| Per-field localisation | 0.5 | ✓ | ~ (per entry) | ✓ | ✓ | — | ✓ | ~ (plugins) |

## Editorial workflow

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity |
|---|---|---|---|---|---|---|---|---|
| Drafts and publishing | ✓ | ✓ | ✓ | ✓ | ✓ | — | ~ (status field) | ✓ |
| Version history and restore | 0.4 | ✓ | ~ | ✓ | ? | — | ✓ | ✓ |
| Autosave | 0.4 | ✓ | — | ✓ | ? | — | — | ✓ |
| Preview links | 0.4 | ✓ | ✓ | ✓ | ? | — | ~ | ✓ |
| Live / visual preview | 0.4 | ✓ | ~ | ~ | ? | — | ~ | ✓ |
| Scheduled publishing | 0.4 | ✓ | ~ | ✓ | ? | — | ~ (flows) | ✓ |
| Releases (publish a group together) | 0.4 | — | ✓ | ~ | ? | — | — | ✓ |
| Review workflow | 0.4 | — | ~ | ~ | ? | — | ~ (flows) | ~ |
| Comments and tasks | 1.0 | — | — | ✓ | — | — | ~ | ✓ |
| Real-time co-editing | — | — | — | ~ | — | — | — | ✓ |

`?` means we couldn't confirm it from the public README.

## Access and security

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity |
|---|---|---|---|---|---|---|---|---|
| Admin login | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| First-run installer | ✓ | ~ | ✓ | — | ✓ | ✓ | ✓ | — |
| API keys | ✓ | ✓ | ✓ | ✓ | ✓ | ~ | ✓ | ✓ |
| Roles | 0.5 | ✓ (as code) | ✓ | ✓ | ✓ | ~ (rules) | ✓ | ✓ |
| Field-level permissions | 0.5 | ✓ | ~ | ~ | ✓ | ~ | ✓ | ~ |
| Single sign-on (SAML, OIDC) | — | ~ | ~ | ~ | ✓ | ~ (OAuth2) | ✓ | ~ |
| Audit log | 0.5 | ~ | ~ | ~ | ? | ~ (logs) | ✓ | ✓ |
| Backups from the admin | ✓ | — | — | n/a | ? | ✓ | — | n/a |

## API and developer experience

| | brace-cms | Payload | Strapi | Contentful | SveltyCMS | PocketBase | Directus | Sanity |
|---|---|---|---|---|---|---|---|---|
| REST | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ~ (GROQ over HTTP) |
| GraphQL | — | ✓ | ✓ | ✓ | ✓ | — | ✓ | ✓ |
| Filtering | 0.6 (search only now) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (GROQ) |
| Full-text search | 0.6 | ~ (plugin) | ~ | ✓ | ? | ~ | ✓ | ✓ |
| Generated TypeScript types | 0.6 | ✓ | ✓ | ~ | ✓ | ~ (community) | ~ | ✓ |
| Hooks / server-side logic | 0.6 | ✓ | ✓ | ~ (functions) | ✓ | ✓ | ✓ (flows) | ~ (functions) |
| Realtime updates | 0.6 | — | — | — | ? | ✓ | ✓ | ✓ |
| Webhooks | 0.4 | ~ (hooks) | ✓ | ✓ | ? | ~ (hooks) | ✓ | ✓ |
| OpenAPI description | 0.6 | ~ (plugin) | ~ (plugin) | — | ? | — | ✓ | — |

## What brace-cms takes from each

| From | Taken | Left out |
|---|---|---|
| **Payload** | TypeScript config as the source of truth; access and hooks as functions; blocks; versions, autosave, live preview; generated types | Living inside a Next.js app; a choice of databases |
| **Strapi** | A visual builder that writes the config; draft and publish; Releases; API tokens; review stages | A plugin marketplace before 1.0 |
| **Contentful** | References and the "used in" view; separate published and preview content; scheduled publishing; webhooks | Hosted-only; content environments (a database copy does the job) |
| **SveltyCMS** | Typed field widgets; per-field localisation and access; first-run installer; themes. Ideas only, because of its license | Four databases; SAML/SCIM; multi-tenancy |
| **PocketBase** | One process, one SQLite file; built-in auth; rule-based access; realtime; backups from the admin | Go; collections that live only in the database |
| **Directus** | Fine-grained permissions; revisions on every change; audit log | Wrapping any existing SQL database |
| **Sanity** | Rich text as structured data; content releases; comments and tasks | Hosted storage; real-time co-editing (for now) |

## What brace-cms does differently

1. **One npm package, one process, one file.** `npx brace-cms` runs the API and the admin. All the
   content is one SQLite file, which you back up or move by copying it.
2. **Schema changes need no migrations.** Entries are stored as JSON documents, so adding a field
   or a collection is a config change. Renames move data in a single command (0.6).
3. **MIT, all of it.** No paid tier and no feature gates. SveltyCMS and Directus are under the
   Business Source License; Strapi and Contentful keep some features for paid plans.
4. **The admin is written in BraceML,** which also makes brace-cms a large test of BraceML.

The trade-offs: no GraphQL, one database engine, and a young project. Login, API keys and drafts
arrived in 0.2; roles and per-field access wait for 0.5, so every admin user can edit everything.
