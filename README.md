<img src="docs/images/banner.png" alt="brace-cms: a small headless CMS. One process, one file." width="100%">

# brace-cms

A small headless CMS: content types defined in TypeScript, a Hono REST API on SQLite, and a
SvelteKit admin whose templates are written in [BraceML](https://github.com/pavlovt/braceml).
MIT licensed.

Documentation: https://pavlovt.github.io/brace-cms/

It is published to npm as one package, `@brace-cms/cms` (the command it installs is `brace-cms`): see [its README](packages/brace-cms/README.md)
for how to use it. This file is about working on it.

## Layout

| Path | What |
|---|---|
| `cms.config.ts` | The content model: collections and their fields. |
| `packages/schema` | `defineConfig`, the field types and validation (Valibot). |
| `apps/api` | The content API: Hono on Node, its routes as [Hino](https://github.com/pavlovt/hino) controllers, SQLite through `node:sqlite`. |
| `apps/admin` | The admin UI: SvelteKit, BraceML, Tailwind v4, shadcn-svelte, Paraglide (en, bg, ar). |
| `apps/site` | The documentation site at https://pavlovt.github.io/brace-cms/: SvelteKit with adapter-static and BraceML, rendering the guides in `docs/guide`. `pnpm --filter @brace-cms/site dev` runs it. |
| `docs/guide` | The guides, in markdown. |
| `packages/create` | `@brace-cms/create`: what `npm create @brace-cms@latest` runs. It writes a project from a template (the example content is `templates/seed.json`). |
| `packages/brace-cms` | The npm package: bundles the schema and API, ships the built admin, and has the `brace-cms` command that serves both on one port. |

All entries share one `entries` table with the fields in a JSON column, so adding a collection
or a field needs no migration.

## Running it

Needs Node 24 and pnpm.

```sh
pnpm install
pnpm --filter @brace-cms/api dev     # http://localhost:4000, database in data/cms.db
pnpm --filter @brace-cms/admin dev   # http://localhost:5180
```

Set `CMS_DB` to move the database and `CMS_API_URL` to point the admin at another API.

To try a BraceML change before it is released, build braceml, then in
`apps/admin/package.json` set `"@braceml/svelte": "link:../../../braceml/packages/svelte"`
(braceml cloned next to this repo) and run `pnpm install`. Don't commit that change.

To run the package as users get it:

```sh
pnpm build
cd packages/brace-cms && pnpm pack   # brace-cms-cms-<version>.tgz, to npm install elsewhere
```

## Examples

[`examples/store`](examples/store) is a bilingual coffee shop with a blog, a contact form and content pages, built
with SvelteKit, Next.js, Nuxt and Angular on the same brace-cms backend, with one test suite that all four pass.
[`examples/docker`](examples/docker) shows a deployment.

## API

The endpoints are in the [API reference](docs/guide/api.md), with the rest of the [guides](docs/guide/), which the
[documentation site](https://pavlovt.github.io/brace-cms/) shows.

## Checks

```sh
pnpm test    # schema and API tests
pnpm check   # TypeScript for schema and API
pnpm build   # builds the admin, then the brace-cms package
```

## Roadmap

See [ROADMAP.md](ROADMAP.md) for what comes next and where each feature comes from, and
[docs/comparison.md](docs/comparison.md) for how brace-cms compares with Payload, Strapi,
Contentful, SveltyCMS, PocketBase, Directus and Sanity.

BraceML bugs found along the way are in [BUGS.md](BUGS.md).
