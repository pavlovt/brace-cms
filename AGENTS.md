# Working on this repo

- Code style: Biome, with tabs, single quotes and 120 columns. Run `pnpm lint` and `pnpm format` before a commit (CI runs
  `pnpm lint` and `pnpm format:check`). `.svelte` files and Markdown are not formatted by it.
- Every user-visible change adds a line under `## Unreleased` in the root CHANGELOG.md (Added, Changed, Fixed,
  Docs, Infrastructure), naming the part it touches (API, admin, CLI, schema), plus a changeset for
  packages/brace-cms/CHANGELOG.md. Commit links are added for earlier commits, since a commit can't name its own
  hash.
- The texts of the admin and the site are in `apps/*/messages/<locale>.json`. A new key goes into every language:
  `pnpm i18n:check` says what is missing (CI runs it), and `pnpm --filter @brace-cms/admin i18n:translate --provider
  deepl` (or `claude`, `openai`, with the key in the environment) fills it in and marks it to review in
  `.review.json`. See the `brace-i18n` docs.

## Security rules

The 2026-12-13 audit ([docs/audit.md](docs/audit.md)) found the same few mistakes again and again. Follow these,
and see the tests that guard them.

- **A new way to read data goes through the same rules as the old ones.** Every path that returns, filters, sorts,
  searches, exports or sends entry data (a query parameter, an endpoint, a webhook or realtime payload, a
  relation `populate`, a version, an MCP tool, a preview) must apply `collection.access.read`, `field.access.read`
  (`hideFields`, and the refusals in `where.ts`, `search.ts` and the `sort` code) and the key's or role's
  collection scope. Add the new path to `apps/api/src/field-access.test.ts`.
- **A new way to write data goes through the same rules too.** `access.create`, `update`, `delete`, `publish`,
  schema validation, relation checks and `If-Match`. Do not call `change()` or write rows directly from a new
  route, release or import without them.
- **Never use a request value as a key of a plain object.** `system[sortName]` with `sort=constructor` was a 500.
  Use a `Map`, `Object.hasOwn`, or an allow-list, and add a test with `constructor` and `__proto__`.
- **A token or link is scoped to what it opens**: collection, entry, site, expiry. Never a global one.
- **Outbound requests need an owner.** A new call to another server (`fetch`, or an injected `fetchFn`) must say
  where it may connect: no private or link-local addresses unless the config allows them, and redirects refused
  or re-checked. Use `safeFetch` (`apps/api/src/safe-fetch.ts`) for any address that comes from stored data, a
  person or an import, passing `webhooks.allowPrivate`. A new file that calls a fixed or operator-set endpoint
  some other way must be added, with a reason, to the list in `apps/api/src/guards.test.ts`.
- **Anything that trusts a header (`X-Forwarded-*`, `Host`, `Origin`) does so only when `trustProxy` is on.**
- **Limit what a stranger can make the server spend**: pixels, bytes, rows, depth, time. Public routes get a cap.
- **A new route is a method of a controller, behind a guard.** The routes are Hino controllers (`*Controller`
  classes, wired in `apps/api/src/engine.ts`), and each names its rule with `@UseGuards(allow('admins'))`; the
  rules are the map `ACCESS` at the end of `createApp`. A controller route without a guard or `@Public()` stops
  the boot (`requireGuards`). Do not add a route with `app.get()` to go around this: a plain route is outside
  that check. The sign-in routers of brace-auth are not controllers: Hino mounts them, open (`routesOf` in
  `engine.ts`), and the middleware that finds the caller leaves their routes alone. A new route also shows in the snapshot of `apps/api/src/routes.test.ts`, with what a caller
  without credentials gets from it: read that line before you accept it.
- **A new workspace package has a `check` script**, so `pnpm check` covers it (guarded in `guards.test.ts`).
- **A fix for one of these starts with a test that fails**, and a guard test is changed only when the rule itself
  has changed.
