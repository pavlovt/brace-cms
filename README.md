# brace-cms

A small headless CMS: content types defined in TypeScript, a Hono REST API on SQLite, and a
SvelteKit admin whose templates are written in [BraceML](https://github.com/pavlovt/braceml).
MIT licensed.

## Layout

| Path | What |
|---|---|
| `cms.config.ts` | The content model: collections and their fields. |
| `packages/schema` | `defineConfig`, the field types and validation (Valibot). |
| `apps/api` | The content API: Hono on Node, SQLite through `node:sqlite`. |
| `apps/admin` | The admin UI: SvelteKit, BraceML, Tailwind v4, shadcn-svelte, Paraglide (en, bg, ar). |

All entries share one `entries` table with the fields in a JSON column, so adding a collection
or a field needs no migration.

## Running it

Needs Node 24 and pnpm. The admin links `@braceml/svelte` from `../braceml/packages/svelte`, so
clone braceml next to this repo and run `pnpm install && pnpm build` there first.

```sh
pnpm install
pnpm --filter @brace-cms/api dev     # http://localhost:4000, database in data/cms.db
pnpm --filter @brace-cms/admin dev   # http://localhost:5180
```

Set `CMS_DB` to move the database and `CMS_API_URL` to point the admin at another API.

## API

| Request | Does |
|---|---|
| `GET /api/collections` | The content model. |
| `GET /api/:collection` | A page of entries. `limit` (max 100), `page`, `sort=name` or `sort=-name`, `q` (searches the title field), `depth=1` (fills in relations). |
| `GET /api/:collection/:id` | One entry. Takes `depth=1`. |
| `POST /api/:collection` | Creates an entry. |
| `PATCH /api/:collection/:id` | Changes the fields sent. `null` clears an optional field. |
| `DELETE /api/:collection/:id` | Deletes an entry. |

Invalid input returns `400` with `{ "error": "invalid", "issues": { "field": ["message"] } }`.

## Checks

```sh
pnpm test    # schema and API tests
pnpm check   # TypeScript for schema and API
pnpm build   # builds the admin
```

## Roadmap

Done: collections, fields and relations; create, read, update, delete and list in the admin.
Next: drafts, media, API keys, a first-run installer. Then the visual content-type builder,
per-field localisation and field-level roles.

BraceML bugs found along the way are in [BUGS.md](BUGS.md).
