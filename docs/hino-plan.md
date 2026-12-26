# Plan: moving the API from plain Hono to Hino

Branch: `hino`. Written 2026-12-23. **Status: done on the branch, except publishing Hino to npm.** The rest
of this file is the plan as it was written; this section says what happened.

## What was done

- Hino got `renderProblem` (0.25.0, gap 1 below), so its own errors have the API's `{ "error": "code" }`.
- Every route of the API is a method of a Hino controller behind a guard, except the routers of `brace-auth`
  (`/api/auth`, passkeys), which answer before the caller is looked for. Since Hino 0.28.0 (the package is
  `hinojs` from 0.26.0) Hino mounts them, open, with its `mount` option: they are in `app.mounts()`, and the
  middleware that finds the caller asks `signIn.answers(c)` and leaves their routes alone.
- For three commits both ways existed, chosen by `engine` / `CMS_ENGINE`, and a test compared them: the same
  routes, and the same answer on each to a caller without credentials and to paths without a route. It found
  one real difference (a media route that answered 404 instead of 401), which was fixed. When they were equal
  the plain Hono path was removed, and the comparison became the snapshot in `apps/api/src/routes.test.ts`.
- Speed, in process, 3 rounds: list 101%, read 114%, keys 98% of plain Hono. No difference to speak of.

## Where it differs from the plan

- **Handlers stayed functions of the Hono context.** A module has its handlers, `(c) => Response`, and a
  controller whose methods call them (`engine.ts`). So Hino's route schemas, `@Body()`-style input and
  response validation are not used, and services are not `@Injectable()` classes: they are values given to
  Hino under a token. This kept 1,030 tests passing at every step. Moving a module to schemas is now a change
  inside that module.
- **Access rules are still middleware**, used as guards through `allow('name')`. The middleware by path
  (`app.use('/api/keys/*', adminsOnly)`) also stays, in front of the controllers, so a path is guarded twice.
  Removing the path middleware is possible once nothing but controllers answers under those paths.
- **Realtime keeps `streamSSE`** inside its handler and not `@Sse()`.
- **Hino's body limit is off** (`bodyLimit: false` in `bootHino`). Since 0.31 it is 1 MiB for every controller, and an
  upload or a long entry has more. Forms, the shop and the uploads keep `bodyLimit()` of Hono.
- **Hino is bundled into `@brace-cms/cms`** from `vendor/hinojs-0.45.0.tgz` (first `hino-0.25.0.tgz`), as `brace-auth` is bundled, so the
  package can be published before Hino is on npm. When it is on npm: depend on it, delete `vendor/`.
  `vendor/brace-i18n-0.3.0.tgz` (translation) is there for the same reason and goes the same way.

## Still missing in Hino

- **On npm** (gap 2). Not blocking any more, see above.
- **Middleware of a controller that needs the route's path.** The two checks in front of the collection
  routes (`withCollection`, `inThisSite`) had to read the entry's id from the path by position, since a
  middleware given to `@Use()` on a class runs for every route under different parameter names. Middleware
  for a group of routes of one controller, or by path, would be cleaner.
- **A path with no route under a guarded prefix.** Plain Hono answered `401` for `PUT /api/posts` (the check
  ran, then nothing matched); controllers answer `404` before any guard. To keep the answers, the checks are
  also mounted as path middleware. A "guard this prefix" option would remove that.
- **Routes from data** (gap 3) work: a class made in a function, with a decorator picked from a `Map`
  (`endpointController` in `core.ts`). Hino now has a test for it; a guide page is still missing.
- **Graceful shutdown for another server** (gap 4) is as it was: brace-cms keeps `shutdown.ts`.
- **Plain routes are outside `requireGuards`** (gap 5): the admin's pages and the path middleware are not seen
  by it. AGENTS.md has the rule instead. `brace-auth`'s routers are no longer among them: Hino 0.27.0 got
  `mount`, and they are mounted with it.
- Hino 0.27.0 also got `routeOf(c)` and `guardUnknownPaths`, which answer the two points above. brace-cms does
  not use them yet: the checks by position and the path middleware are still there.

[Hino](https://github.com/pavlovt/hino) (0.24.0, not on npm yet) is an application layer on top of Hono:
controllers, dependency injection, route schemas, guards, lifecycle. It does not replace Hono. An app made
with Hino's `createApp` has a plain Hono instance at `app.hono`, so "Hono or Hino" is a choice of how the
routes are wired, not of the HTTP engine.

The move has two goals: brace-cms uses Hino, and brace-cms is the first large application that tests Hino.

## Decisions

| Question | Decision |
|---|---|
| How far | Every route, step by step. Hino owns the app first; then each module becomes controllers. |
| Choosing the engine | A switch for the time of the move: `engine: 'hono' \| 'hino'`. Both run the whole test suite in CI. Hino becomes the default, then the Hono path is removed. It is not a permanent option. |
| Getting Hino | From the local checkout while the branch lives; from npm before the branch merges. |
| Error shape | The API keeps `{ "error": "code" }`. No `application/problem+json`. |

## What the API uses of Hono today

- `apps/api/src/app.ts` (4,471 lines) builds everything in one function, `createApp()`, which is
  synchronous. About 295 route and middleware registrations are in it; 48 of them are the generic
  `/api/:collection` routes.
- 17 more files each return a small Hono router that `app.ts` mounts with `app.route()`: keys, users, audit,
  backups, webhooks, releases, forms, automations, builder, media, visitors, oauth, auth, shop, shop-orders,
  shop-webhook, shop-privacy.
- Access rules are middleware by path: `app.use('/api/keys/*', adminsOnly)`.
- Errors are returned, not thrown: `c.json({ error: '...' }, 4xx)` in about 280 places, plus `app.onError`
  (`invalid_json`, `internal`) and `app.notFound` (`not_found`).
- Helpers: `bodyLimit` (5 files), `cors`, `streamSSE` (realtime), `createMiddleware`, `getConnInfo`,
  `getRequestListener`, `serve`.
- Tests: 86 files in `apps/api`, 169 calls of `createApp(...)` (none awaited), 286 of `app.request(...)`.
- `packages/brace-cms/src/server.ts` (`createCms`) wraps the app for `node:http` together with the admin,
  passes `{ braceAdmin: true }` as the Hono `env`, and has a synchronous `close()`.

## What is missing in Hino

Found by reading Hino's source and guides. Nothing has been run yet: step 0 below checks each point with code.

### Needed before the move can finish

1. **A way to give Hino's own errors the application's shape.** Hino sets `hono.onError` and `hono.notFound`
   itself and always answers `application/problem+json` (`problemResponse` in `src/http/exceptions.ts`).
   `mapError` is only asked about errors that are not an `HttpException`. So a failed route schema, a guard
   that refuses, a body over the limit and an unknown path can't be answered as `{ "error": "invalid" }`,
   `forbidden`, `too_large`, `not_found`.
   Proposed: `createApp({ renderProblem: (problem, c, error) => Response })`, called wherever
   `problemResponse` is today, with the `ValidationException`'s issues available.
   Until it exists, `app.hono.onError(...)` and `app.hono.notFound(...)` set after `createApp` work, but they
   switch off `mapError` and Hino's error log, so this is for step 1 only.
2. **Hino on npm.** `@brace-cms/cms` is published and lists its dependencies. The name `hino` is free today.
   Needed before the branch merges, not before work starts.

### Would help, not blocking

3. **Routes that come from data.** `config.endpoints` gives a method and a path at run time, and whole
   modules (shop, builder) exist only when configured. A class made inside a function, with the decorators
   applied there, should work; Hino has no guide or example for it. Add a test and an example to Hino, or a
   small function that builds a controller from a list of routes.
4. **Graceful shutdown for a server that is not Hino's.** `hino/node` has only `listen(app)`. brace-cms
   serves the API and the admin from its own `node:http` handler, so it can't use it. A request listener
   with the same shutdown steps would let brace-cms drop `packages/brace-cms/src/shutdown.ts`. Until then
   brace-cms keeps its own and calls `await app.close()`.
5. **Plain routes inside Hino's rules.** `requireGuards` and `app.routes()` see controller routes only.
   While old routers are mounted on `app.hono`, they are outside the check. This ends when the move ends, so
   it only matters if the move stalls.
6. **Typed context variables.** The API reads `c.get('principal')` and others about 170 times through
   `Hono<Env>`. Check that a handler and a guard can take `Context<Env>` without a cast.

### On the brace-cms side (not Hino's to fix)

- Hino's `createApp` and `app.close()` are asynchronous. `createApp` of `@brace-cms/api` becomes `async`
  (169 call sites in tests), and `Cms.close()` returns a promise, a small change of the public type.
- Vitest 5 needs `decorators()` from `hino/vite`; `apps/api` and `packages/brace-cms` have no Vitest config
  yet. `tsconfig.base.json` needs `ESNext.Decorators` in `lib`. tsup (`target: 'node24'`) and the
  single-file build must compile decorators: to be checked.
- A symlink to `D:\work\hino` would load a second copy of `hono` from Hino's own `node_modules`, and
  `instanceof HTTPException` would fail across the two. Use a packed tarball instead (step 0).

## The switch

```ts
createApp({ config, db, engine: 'hino' }) // default: $CMS_ENGINE, else 'hono' until step 5
```

- One copy of the logic. Each module is split in two: a **service** (what `createKeys(db, ...)` does today,
  without `c`: plain arguments in, a result or a typed error out) and its **HTTP wiring**. The wiring exists
  twice while the switch lives: the Hono router of today, and a Hino controller. Both call the service.
- Access rules stay single too: one predicate (`isAdmin(principal)`), used by the path middleware on the
  Hono side and by a guard on the Hino side. No rule of AGENTS.md is written twice.
- With `engine: 'hino'`, converted modules are controllers and the rest are the old routers, mounted on
  `app.hono` after `createApp`. With `engine: 'hono'`, nothing of Hino is loaded.
- App middleware (timing, security headers, error details, CORS, the principal, audit) moves into one list
  that both engines use: `app.use('*', ...)` on one side, `createApp({ middleware })` on the other.
- CI runs `pnpm test` twice, with `CMS_ENGINE=hono` and `CMS_ENGINE=hino`. A new test compares the two
  apps: the same methods and paths, and the same answer for a request without credentials on each.
- `guards.test.ts` gains: with `engine: 'hino'` the app boots with `requireGuards: true`, so a controller
  route without a guard or `@Public()` fails the boot. `field-access.test.ts` runs under both engines.

## Steps

Each step ends with `pnpm lint`, `pnpm check` and the tests green under both engines, and is committed
on its own.

**0. Setup and a trial (in both repositories)**
- Hino: add `renderProblem` (point 1), and the test or example for routes from data (point 3).
- Here: `pnpm --dir ../hino build && pnpm --dir ../hino pack`, depend on the tarball, and a script to
  refresh it. The tarball is committed under `vendor/` on this branch so CI can install; it goes away when
  Hino is on npm.
- Vitest configs with `decorators()`, the `lib` setting.
- One throwaway controller, tested four ways: Vitest, `tsx`, the tsup build, the single-file build. Also
  the typed `Context<Env>` check (point 6). Anything that fails goes back to Hino first.

**1. The switch and the shell**
- `createApp` becomes `async`; `createCms`, `server.ts` and the 169 test call sites follow.
- The `engine` option. With `hino`: Hino's `createApp` with the shared middleware list, `mapError` for
  `SyntaxError`, `renderProblem` for the `{ error }` shape, `logger: false` in tests, and every old router
  mounted on `app.hono`. Timers (`webhooks.stop`, `scheduler.stop`, flags) become shutdown hooks.
- The comparison test and the CI matrix.
- Changelog: Added, API: the `engine` option, marked experimental. Version: MINOR.

**2. The mounted modules**, smallest first, one commit each: keys, audit, backups, users; then webhooks,
releases, forms, automations, builder; then media (uploads, body limits, `/uploads`); then auth, oauth,
visitors; then shop, shop-orders, shop-webhook, shop-privacy. For each:
1. Split the service from the router. Tests stay green on Hono alone: a refactor, nothing else.
2. Write the controller: route schemas in valibot (Hino takes any Standard Schema) where the body is fixed,
   guards from the shared predicates, `@BodyLimit`.
3. Run the module's tests under both engines.

**3. The fixed routes of `app.ts`**: configuration, views, trash, redirects, sites, schedules, preview,
flags, dashboard, locales, modules, collections, `openapi.json`, `mcp`, and realtime (`streamSSE` becomes
`@Sse()`).

**4. The collection routes**: the 48 `/api/:collection` routes, with `withCollection` and `inThisSite` as
controller middleware, and `config.endpoints` as routes from data. Last, because a generic
`/api/:collection` controller registered first would answer for the fixed paths of old routers.

**5. Hino by default.** Publish Hino to npm, replace the tarball with a version range, drop `vendor/`,
merge to `main`, release. `CMS_ENGINE=hono` stays as a way back for one or two releases.

**6. Remove the Hono path.** Delete the routers, the option, the comparison test and the CI matrix.
Services become `@Injectable()` classes with `inject()`. Update AGENTS.md (the access rules now name guards
and `requireGuards`), `docs/guide/integration.md`, `docs/llms.txt` and the package keywords.

Not part of this plan, to decide after step 6: Hino's `openapi`, `mcp` and `schedule` plugins in place of
`openapi.ts`, `mcp.ts` and the scheduler. Those are generated from the content model today, not from the
routes, so they are a separate piece of work.

## Risks

- **`app.ts` is one closure.** Its routes share local state (`change()`, hooks, caches). Splitting services
  out of it is most of the work of steps 3 and 4 and has nothing to do with Hino. It can start before
  step 0 is finished.
- **Two wirings for a while.** A route changed on `main` during the move must change in both. Keep the
  move short, and let the comparison test catch a path that exists on one side only.
- **Speed.** Hino measures 91-108% of plain Hono on its own benchmark. Measure the CMS's list and read
  routes under both engines before step 5.
- **Hino changes under us.** It is at 0.24 and moves daily. The tarball pins what the branch tests against;
  refresh it on purpose, not on every install.
