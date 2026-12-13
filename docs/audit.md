# brace-cms Project Analysis & Recommendations Report

*Audit date: 2026-12-13 (commit `ad4f319`)*

## 1. Executive Summary & Health Scorecard

**Baseline verification:** `pnpm check` passed across `packages/schema`, `apps/api`, `packages/brace-cms`, and `packages/create`. `pnpm test` passed all **545 tests** (`schema`: 70, `api`: 457, `brace-cms`: 7, `create`: 11). Documentation, `examples/docker`, and `apps/site` are notably well-maintained and aligned with the implementation.

However, the multi-track audit uncovered **concrete security, data-integrity, performance, UX, and packaging weak points**—plus two architectural blockers for upcoming `ROADMAP.md` features (such as the Shop plugin).

### Domain Scorecard

| Domain | Audit Track & Model | Rating | Key Takeaway |
|---|---|---|---|
| **Security & Auth** | Track 2 (`pro`) | **Needs Attention** | Solid crypto/SQL parameterization foundations, but high-impact authorization bypasses (global preview tokens, `sort`/`q` field-access leak, release publish bypass), Sharp DoS, SSRF, and proxy IP spoofing. |
| **Core Architecture & SQLite** | Track 3 (`pro`) | **Good, with Scaling Traps** | Clean single-table design, but missing `published` slug/unique indexes, `upload` N+1 queries, `TEMP` trigger desync risk, 1ms `If-Match` races, and main-thread `VACUUM INTO` blocking. |
| **Schema Contract** | Track 3 (`pro`) | **Good, with Edge-Case Bugs** | Strong Valibot base, but conditional `group`/`array`/`blocks` and `required` `relation`/`upload` (`many: true`) have validation gaps. |
| **Admin UI, i18n & BraceML** | Track 4 (`flash`) | **Fair** | Zero template type-checking across 42 BraceML files (plus hidden `.ts` errors), data-loss risks on form/autosave errors, read-only `RichTextEditor` bug, and widespread RTL physical-CSS bugs. |
| **CLI, Packaging & Create DX** | Track 5 (`flash`) | **Needs Attention** | Missing graceful `SIGTERM`/`SIGINT` shutdown and `db.close()`, `sharp` omitted from `peerDependencies` (breaks pnpm), `--features s3` fails on scaffold, and `--binary` breaks optional peer deps. |
| **Tests & Benchmarks** | Track 7 (`flash`) | **Strong API / Weak CLI & Bench** | 545 passing tests with great API breadth, but 0 Vitest tests for `cli.ts`/`preview.ts`/`makeVariant`, wall-clock `setTimeout` sleeps, and `:memory:`-only sequential benchmarks. |
| **Docs, Examples & Repo Hygiene** | Tracks 1 & 6 (`flash_lite`) | **Strong Docs / Missing Lint** | Docs & Docker examples closely match code; missing linter/formatter and admin `check` script in CI. |

---

## 2. Critical & High-Priority Weak Points (What Should Be Changed First)

### A. Security & Access Control

> [!CAUTION]
> The first three findings below are confirmed authorization / access-control bypasses directly verified in `apps/api/src/`.

1. **Unscoped Global Preview Tokens Enable Cross-Collection & Cross-Site Draft Exfiltration** *(High)*
   - **Where:** [preview.ts](../apps/api/src/preview.ts#L18-L30), [app.ts](../apps/api/src/app.ts#L287-L306), [app.ts](../apps/api/src/app.ts#L2348-L2372)
   - **Weak point:** `preview.issue()` signs only `String(expires)` with no collection, entry ID, site, or revocation ID. `readRule`/`canRead` treat `p.type === 'preview'` as authorized to read **all drafts across every collection and site**, bypassing `collection.access.read`, role limits, and API key `collections` scoping. Because `POST /api/:collection/:id/preview` is gated only by `writersOnly(c)`, any single-collection write API key or low-privilege role can mint a global draft-read token.
   - **Change:** Bind preview tokens to `{ collection, id, site, exp, jti }`, enforce those claims in `withCollection`/`populate`, check entry-level permission in `previewLink`, and support revocation/secret rotation.

2. **`field.access.read` Bypass via `sort` (`next` Cursor Leak) and `?q=` Search Oracle + `sort=constructor` SQL Crash** *(High)*
   - **Where:** [app.ts](../apps/api/src/app.ts#L1861-L1866), [app.ts](../apps/api/src/app.ts#L1902-L1908), [app.ts](../apps/api/src/app.ts#L1943-L1951)
   - **Weak point:** Unlike `where.ts` and `search.ts`, `?sort=` and `?q=` never check `field.access?.read`. Sorting by a restricted field (`?sort=secret&limit=1`) puts the raw restricted field value into `cursor_key` and returns it base64url-encoded in `next`. Additionally, `system[sortName]` lacks `Object.hasOwn`, so `?sort=constructor` on any public collection interpolates `function Object() { [native code] }` into SQL (`500` DoS).
   - **Change:** Reject `?sort=<field>` and disable `?q=` when `field.access?.read` is defined; guard `system` lookup with `Object.hasOwn(system, sortName)` (or a `Map`).

3. **Release Publishing Bypasses `collection.access.publish` & Schema Re-Validation** *(High)*
   - **Where:** [app.ts](../apps/api/src/app.ts#L460-L468)
   - **Weak point:** `POST /api/releases/:id/publish` calls `change()` directly without checking `collection.access.publish` per entry or re-running `validate()`/`checkRelations()`/`validateCustom()` on `row.data`.
   - **Change:** Enforce `collection.access.publish` and schema/relation validation for every item in a release before committing.

4. **Sharp `coverCrop` Dimension Explosion & Unbounded Image Decompression DoS** *(High)*
   - **Where:** [variants.ts](../apps/api/src/variants.ts#L56-L74), [variants.ts](../apps/api/src/variants.ts#L120-L143), [media.ts](../apps/api/src/media.ts#L71-L110)
   - **Weak point:** Unauthenticated `GET /uploads/:id/:filename?w=4000&h=4000&fit=cover` on an extreme aspect-ratio image (e.g., `16000x1`) computes `scale = 4000` and asks `sharp` to allocate a `64,000,000 x 4,000` intermediate image before `.extract()`, crashing/hanging Node. `imageInfo()` has no pixel-count ceiling, there is no Sharp concurrency semaphore, and failed `.tmp` writes leak and permanently consume the `maxCachedVariants = 30` cache limit.
   - **Change:** Enforce a max pixel ceiling on upload and `limitInputPixels` in `sharp(...)`; clamp `coverCrop` intermediate dimensions (or extract before upscaling); bound Sharp concurrency; use `randomUUID()` for `.tmp` files and unlink in `catch`/`finally`.

5. **Rate Limiting Gaps, `X-Forwarded-For` Spoofing, and Shared-Bucket Proxy DoS** *(High)*
   - **Where:** `brace-auth` (`hono.js:231-249, 286-328`, `chunk-CPT57PJ4.js:51-77`), [audit.ts](../apps/api/src/audit.ts#L111-L122), [server.ts](../packages/brace-cms/src/server.ts#L52-L53)
   - **Weak point:** Admin `/login` and `/login/code` only throttle by `email` (no per-IP limit, allowing password spraying and account lockout attacks). `audit.addressOf` trusts the **leftmost** `X-Forwarded-For` IP whenever `trustProxy` is true or the socket is loopback—allowing spoofed headers to bypass all IP limiters. Conversely, `server.ts` omits `ADDRESS_HEADER`, so behind a proxy all admin-forwarded requests collapse into `127.0.0.1` (shared-bucket DoS). In-memory limiter maps also scan O(N) once `size > 10_000`.
   - **Change:** Add per-IP rate limiting to admin auth routes; parse rightmost untrusted proxy hop only when `trustProxy` is explicitly enabled; configure `ADDRESS_HEADER` in `server.ts`; use bounded LRU or SQLite-backed rate-limit storage.

6. **Outbound SSRF in Webhooks and WordPress Importer** *(High)*
   - **Where:** [webhooks.ts](../apps/api/src/webhooks.ts#L48-L64), [wordpress.ts](../apps/api/src/wordpress.ts#L147-L166)
   - **Weak point:** Webhooks only validate `http:`/`https:`, allowing calls to loopback/RFC1918/cloud metadata (`169.254.169.254`) with status/error/timing feedback in `deliveries`. WordPress WXR imports fetch `<img src>` URLs with redirects enabled and no private-IP blocking.
   - **Change:** Introduce a shared `safeFetch` helper that resolves DNS, blocks loopback/link-local/RFC1918/ULA ranges, pins resolved IPs against DNS rebinding, and re-validates or disables redirects.

---

### B. Core Architecture, Schema Contract & SQLite Data Layer

7. **Missing `published` Indexes on `unique`/`slug` Fields & Auxiliary Table Full Scans** *(High)*
   - **Where:** [db.ts](../apps/api/src/db.ts#L669-L713), [app.ts](../apps/api/src/app.ts#L1945), [redirects.ts](../apps/api/src/redirects.ts#L64-L76), [bench.ts](../apps/api/bench/bench.ts#L119)
   - **Weak point:** `uniq_*` indexes only `json_extract(data, ...)`, **not** `published`—so standard `GET /api/posts?where[slug][eq]=foo` full-scans the collection unless `index: true` is manually duplicated. `tree: true` auto-adds `parent` without `index: true` (causing recursive full scans on publish). Mixed `ORDER BY ... DESC, id ASC` triggers `TEMP B-TREE FOR LAST TERM OF ORDER BY` (missed by `bench.ts:119`). Auxiliary tables (`versions`, `schedules`, `release_items`, `redirects`, `webhook_deliveries`, `webhook_attempts`, `visitor_sessions`, `automation_runs`) also lack key lookup/purge indexes.
   - **Change:** Auto-index `published` for `unique`/`slug` fields; add `index: true` on `tree` `parent`; add the missing auxiliary indexes; align `DESC` index order and update `bench.ts:119` to catch `TEMP B-TREE FOR LAST TERM OF ORDER BY`.

8. **N+1 `media.find()` Queries in `populate()` and Unchecked Media/Unpublish References** *(High)*
   - **Where:** [app.ts](../apps/api/src/app.ts#L677-L791), [media.ts](../apps/api/src/media.ts#L326-L342)
   - **Weak point:** `prefetch()` batches `relation` IDs, but `upload` fields still execute individual `media.find(id)` queries per item across all entries/blocks/depth levels. `treePath()` similarly walks ancestors per entry. `DELETE /api/media/:id` never checks `entry_refs`, silently breaking entries using that file; `hideFields()` also runs *after* `populate()`, prefetching hidden relations.
   - **Change:** Batch-prefetch `media` IDs in `prefetch()`, run `hideFields()` before `populate()`, and track `upload` IDs in `entry_refs` to guard `DELETE /api/media/:id`.

9. **Non-Atomic `PATCH` Read-Merge-Write, 1ms `If-Match` Collisions & Multi-Step Writes Outside Transactions** *(High)*
   - **Where:** [app.ts](../apps/api/src/app.ts#L883-L1143), [app.ts](../apps/api/src/app.ts#L2099-L2138), [trash.ts](../apps/api/src/trash.ts#L46-L50), [+page.server.ts](../apps/admin/src/routes/[collection]/[id]/+page.server.ts#L224-L285)
   - **Weak point:** `If-Match` compares 1ms ISO `updated_at` timestamps (two fast writes within 1ms collide); `PATCH` merges `existing` before async awaits (`resolveEmbeds`, `validateCustom`, `beforeChange`), risking silent lost updates and `freeSlug` TOCTOU races; admin `unpublish`/`restore`/`stage` omit `If-Match`; `finish()` writes versions/redirects/webhooks outside `atomically()`; `trash.purge()`, `visitors.forget()`, and multi-table deletes run without `BEGIN...COMMIT`.
   - **Change:** Add a monotonic integer `revision` column for `ETag`/`If-Match`; move `freeSlug`, `checkRelations`, merge conflict checks, and deterministic `finish()` DB writes inside `atomically()`; send `If-Match` on admin `unpublish`/`restore`/`stage`; wrap multi-table deletes/purges in transactions.

10. **`VACUUM INTO` Blocks the Main Event Loop & `TEMP` Triggers Permanently Desync on External Writes** *(High)*
    - **Where:** [backup.ts](../apps/api/src/backup.ts#L23-L27), [references.ts](../apps/api/src/references.ts#L73-L130), [search.ts](../apps/api/src/search.ts#L47-L125)
    - **Weak point:** `db.prepare('VACUUM INTO ?').run(file)` runs synchronously on the main thread, freezing all HTTP/SSE traffic during backups; there is also no backup deletion or retention cap. Meanwhile, `entry_refs` and `entries_search` rely on `TEMP` triggers with JS UDFs—any CLI/external write (e.g., `renames.ts`) bypasses them and never self-heals on restart if config hash is unchanged.
    - **Change:** Offload backups to a Worker thread / child process and add backup retention/delete endpoints; add a dirty/reindex mechanism (or `PRAGMA data_version` check) so `entry_refs` and `entries_search` recover from external/CLI writes.

11. **Schema Validation Bugs on Conditional Groups/Arrays/Blocks and `required` `relation`/`upload` (`many: true`)** *(High)*
    - **Where:** [packages/schema/src/index.ts](../packages/schema/src/index.ts#L1616-L1670), [packages/schema/src/index.ts](../packages/schema/src/index.ts#L1759-L1790), [packages/schema/src/index.ts](../packages/schema/src/index.ts#L1816)
    - **Weak point:** Conditional `group`/`array`/`blocks` are unconditionally defaulted to `{}`/`[]`, causing required subfields or `minRows` to fail even when `condition` is false; sending `null` on full validation misreports `'Unknown field'`. `relation`/`upload` with `many: true` and `required: true` accept `[]`.
    - **Change:** Skip `{}`/`[]` defaulting and `minRows` when `!conditionMet(...)`, fix `strict_object` issue classification at line `1816`, and add `v.minLength(1, required)` / `v.nonEmpty(required)` for required relations/uploads.

---

### C. Admin UI, Editing UX, i18n/RTL & BraceML

12. **Zero Template Type-Checking Across 42 BraceML Files + Hidden `.ts` Errors in `apps/admin`** *(High)*
    - **Where:** [apps/admin/package.json](../apps/admin/package.json#L10-L16), [BUGS.md](../BUGS.md#L12-L14), [+page.server.ts](../apps/admin/src/routes/[collection]/[id]/+page.server.ts#L46-L84), [login/+page.server.ts](../apps/admin/src/routes/login/+page.server.ts#L30)
    - **Weak point:** `pnpm -r check` and CI skip `apps/admin` completely. `svelte-check` fails with 60 errors across 42 BraceML templates, and even plain `tsc --noEmit` fails on real unnarrowed `ApiResult<T>` `.data`/`.status` bugs in `+page.server.ts`.
    - **Change:** Fix the `ApiResult` narrowing bugs immediately, add a `"check"` script to `apps/admin/package.json` (`svelte-kit sync && tsc --noEmit` now, plus a BraceML-to-Svelte pre-pass for `svelte-check`), and wire it into CI.

13. **Editing Data-Loss & Read-Only Bugs in Admin Forms** *(High)*
    - **Where:** [RichTextEditor.svelte](../apps/admin/src/lib/components/RichTextEditor.svelte#L66-L95), [[collection]/[id]/+page.svelte](../apps/admin/src/routes/[collection]/[id]/+page.svelte#L171-L224), [[collection]/[id]/+page.svelte](../apps/admin/src/routes/[collection]/[id]/+page.svelte#L354-L389), [EntryFields.svelte](../apps/admin/src/lib/components/EntryFields.svelte#L67-L76)
    - **Weak point:**
      - `RichTextEditor` stays editable inside `<fieldset disabled>` (read-only, locked, or field-restricted entries) because `<fieldset disabled>` does not disable `contenteditable`.
      - `use:enhance` on Save/Publish ignores `result.type === 'error'` (network/500), letting SvelteKit navigate to `+error.svelte` and wipe all unsaved edits.
      - Autosave ignores `body.issues` returned by `autosave/+server.ts`, never retries failed saves without further typing, and switching locale tabs silently discards invalid JSON edits.
      - Entry lock check runs asynchronously on mount, briefly leaving locked entries editable.
    - **Change:** Pass `disabled` into `RichTextEditor` (`editor.setEditable(!disabled)`); intercept `result.type === 'error'` before `update()` in `use:enhance`; surface autosave field `issues` and retry on reconnect; resolve initial lock state in `+page.server.ts`.

14. **RTL (`ar`) Layout Breakage, English-Only Validation Errors & Keyboard Accessibility Blockers** *(High)*
    - **Where:** `apps/admin/src/lib/components/ui/{table,sheet,sidebar,select,alert-dialog}/*`, [media/+page.svelte](../apps/admin/src/routes/media/+page.svelte#L36-L40), [SchemaFields.svelte](../apps/admin/src/lib/components/SchemaFields.svelte#L75-L90)
    - **Weak point:** Physical CSS classes (`text-left`, `right-4`, `ml-2`, `pr-8`, `side="left"`) misalign table headers, sheet close buttons, select checkmarks, and mobile sidebars in Arabic RTL. Schema validation errors are hardcoded English. The media focal-point picker pins to `(0, 0)` on keyboard `Enter`/`Space`, and `SchemaFields` nests `<Button>`s inside `<summary>`.
    - **Change:** Switch `ui/` components to logical Tailwind utilities (`text-start`, `end-*`, `ps-*`/`pe-*`, `ms-*`), localize schema validation codes via Paraglide, add keyboard/slider support to focal-point selection, and move action buttons out of `<summary>`.

---

### D. CLI, Packaging & Scaffolding DX

15. **No Graceful Shutdown (`SIGTERM`/`SIGINT`) or `db.close()` + Timer Crashes on `cms.close()`** *(High)*
    - **Where:** [cli.ts](../packages/brace-cms/src/cli.ts#L105-L329), [bundle.ts](../packages/brace-cms/src/bundle.ts#L80-L92), [server.ts](../packages/brace-cms/src/server.ts#L72-L75), [webhooks.ts](../apps/api/src/webhooks.ts#L126), [schedules.ts](../apps/api/src/schedules.ts#L72)
    - **Weak point:** `start`/`run` never catch `SIGTERM`/`SIGINT` to drain HTTP connections and checkpoint/close WAL SQLite; one-shot commands (`seed`, `import`, `backup`, `rename`) exit without `db.close()`. Calling `cms.close()` leaves webhook/scheduler timers firing into a closed DB without `db.isOpen` guards.
    - **Change:** Register `SIGINT`/`SIGTERM` graceful shutdown handlers, close `db` in `finally` across all CLI commands, and expose a full timer teardown hook called by `cms.close()`.

16. **`sharp` Omitted from `peerDependencies` (Breaks pnpm) & `--features s3` Fails Immediately on Scaffold** *(High)*
    - **Where:** [packages/brace-cms/package.json](../packages/brace-cms/package.json#L62-L80), [scaffold.ts](../packages/create/src/scaffold.ts#L153-L166), [packages/create/src/index.ts](../packages/create/src/index.ts#L130-L136)
    - **Weak point:** `sharp` is missing from optional `peerDependencies`, so under pnpm's strict `node_modules` layout, `import('sharp')` inside `@brace-cms/cms` fails even when installed by the user. In `@brace-cms/create`, `--features s3` generates unconditional S3 config that causes `defineConfig()` to throw during the scaffold's own `seed` and `types` steps when `S3_BUCKET` isn't set yet.
    - **Change:** Add `"sharp"` as an optional `peerDependency` in `packages/brace-cms/package.json`; guard generated S3 `storage` in `scaffold.ts` with `process.env.S3_BUCKET ? { ... } : undefined`.

17. **`brace-cms build --binary` Breaks Optional Peer Deps, `import.meta.url`, and Leaks ~100 MB Node Binary on Error** *(High)*
    - **Where:** [build.ts](../packages/brace-cms/src/build.ts#L33-L109)
    - **Weak point:** `starter.cjs` loads the bundle via a `data:` URL, which cannot resolve external bare specifiers (`sharp`, `@simplewebauthn/server`, `oauth4webapi`). `build.ts` overwrites `import.meta.url` with `process.execPath` even for non-binary `app.mjs`, and copies the ~100 MB Node executable *before* checking if `postject` is installed (leaking it on error).
    - **Change:** Check `postject` and create output directories *before* copying `process.execPath` (cleaning up on failure), preserve `import.meta.url` in `app.mjs`, and warn or resolve optional deps from `cwd` in `--binary`.

---

## 3. Medium-Priority Weak Points Summary

| Area | Finding | Key File(s) |
|---|---|---|
| **Auth Lifecycle** | First-run `/setup` TOCTOU race (`hashPassword` before `countUsers` + no `BEGIN IMMEDIATE`); OAuth admin `"" ?? dummyHash` timing oracle; pre-validation `scrypt` CPU DoS on invalid tokens; 2FA enable/disable & passkey/OAuth removal lack `confirm()` and fail to revoke other sessions/tickets. | `brace-auth` (`hono.js`, `chunk-CPT57PJ4.js`), [visitors.ts](../apps/api/src/visitors.ts#L354-L473) |
| **XSS & Content** | `renderRichText(..., { embeds: true })` interpolates unsanitized `embed.html`; unsanitized SVGs served inline; unaudited `GET /api/backups/:name` downloads with plaintext `totp_secret`/`preview_secret` in DB. | [richtext.ts](../packages/schema/src/richtext.ts#L171-L176), [media.ts](../apps/api/src/media.ts#L367-L376), [backup.ts](../apps/api/src/backup.ts#L59-L67) |
| **MCP & Proxy** | MCP `get_entry` with `id: "events"` hits SSE `/events` and hangs 1 hour; `server.ts` forces `x-forwarded-proto` regardless of `trustProxy`; `outside.ts` `crossOrigin()` ignores protocol and omits `Sec-Fetch-Site`. | [mcp.ts](../apps/api/src/mcp.ts#L138-L149), [server.ts](../packages/brace-cms/src/server.ts#L52-L67), [outside.ts](../apps/api/src/outside.ts#L15-L30) |
| **Versions & Webhooks** | `publish` versions & `webhook_deliveries` grow unboundedly with no retention pruning; sliding 10m autosave squash can erase hours of history; `webhooks.emit` leaks `access.read`-restricted fields; `validateCustom` skips localized nested fields and runs on false `condition`s. | [versions.ts](../apps/api/src/versions.ts#L28-L84), [webhooks.ts](../apps/api/src/webhooks.ts#L80-L138), [packages/schema/src/index.ts](../packages/schema/src/index.ts#L1686-L1715) |
| **CLI & Create** | `.then(onFulfilled, onRejected)` in `cli.ts:198` misses `defineConfig` throws; empty env vars (`CMS_DB=""`, `PORT=""`) and trailing slash on `CMS_API_URL` break requests; no `--host`/`HOST` option; scaffold `tsconfig.json` uses `moduleResolution: "Bundler"` (diverges from Node 24 runtime); `CHANGELOG.md` missing from `@brace-cms/cms` `files`. | [cli.ts](../packages/brace-cms/src/cli.ts#L100-L201), [scaffold.ts](../packages/create/src/scaffold.ts#L241), [packages/brace-cms/package.json](../packages/brace-cms/package.json#L40-L45) |
| **Admin UI & A11y** | Unnoticed Svelte 5 reactivity warnings (`FieldInput`, `EntryFields`); monolithic `FieldInput.svelte` (514L) & `[collection]/[id]/+page.svelte` (659L); toolbar lacks roving `tabindex`; native `confirm()`/`prompt()` and `<details>` popovers; unchecked `fetch()` calls and missing `busy` states. | [FieldInput.svelte](../apps/admin/src/lib/components/FieldInput.svelte#L81-L286), [RichTextEditor.svelte](../apps/admin/src/lib/components/RichTextEditor.svelte#L151-L170) |
| **Tests, Bench & CI** | 0 Vitest tests for `cli.ts`, `preview.ts`, and `makeVariant` (`sharp`); real `setTimeout` sleeps in API/E2E tests; `bench.ts` uses `:memory:` SQLite, runs strictly serially, and never benchmarks unindexed/JSON/auth/publish workloads; no linter/formatter in CI. | [bench.ts](../apps/api/bench/bench.ts#L43-L133), [app.test.ts](../apps/api/src/app.test.ts#L879-L970), [.github/workflows/ci.yml](../.github/workflows/ci.yml) |

---

## 4. What Could Be Done Better (Prioritized Improvement Roadmap)

### Quick Wins (< 1 Day Each)
1. **Patch the 4 immediate API security holes:** `Object.hasOwn(system, sortName)`, block `field.access?.read` in `sort`/`q`, enforce `collection.access.publish` in Releases, and reserve `events`/`access` in `mcp.ts`.
2. **Fix packaging & scaffold footguns:** Add `sharp` as optional `peerDependency`, guard `S3_BUCKET` in `packages/create/src/scaffold.ts`, fix `cli.ts:198` error handling, and add `HOST`/`--host` + trailing-slash stripping on `CMS_API_URL`.
3. **Fix admin editor & type-check quick wins:** Narrow `ApiResult` in `+page.server.ts`, add `apps/admin` `"check"` script (`svelte-kit sync && tsc --noEmit`), intercept `result.type === 'error'` in `use:enhance`, and pass `disabled` into `RichTextEditor`.
4. **Add missing SQLite indexes:** Auto-index `published` for `slug`/`unique` fields, set `index: true` on `tree` `parent`, and add the missing auxiliary table indexes.

### Medium-Term Refactors (1–3 Days Each)
1. **Scope & harden auth/security:** Scope preview tokens to `{ collection, id, site, exp, jti }`; add per-IP admin login throttling and rightmost-hop `trustProxy` parsing; introduce a shared SSRF-safe `safeFetch`; add baseline security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) and optional `CMS_SECRET` envelope encryption for TOTP/preview/webhook secrets.
2. **Harden SQLite lifecycle & concurrency:** Add graceful `SIGTERM`/`SIGINT` shutdown + timer teardown; replace 1ms `If-Match` timestamps with monotonic `revision` integers; move `freeSlug`/`checkRelations`/deterministic `finish()` writes inside `atomically()`; batch-prefetch `media` in `populate()`; offload `VACUUM INTO` backups to a worker thread with retention limits.
3. **Upgrade Admin RTL, Validation & Modularity:** Convert `ui/` components to logical CSS utilities for Arabic RTL; surface autosave field `issues`; split `FieldInput.svelte` and `[collection]/[id]/+page.svelte`; replace `confirm()`/`prompt()` with `AlertDialog`.
4. **Close Test & Benchmark Blind Spots:** Add Vitest suites for `cli.ts`, `preview.ts`, and mocked `sharp` `makeVariant`; replace wall-clock `setTimeout`s with `vi.waitFor`/fake timers; upgrade `bench.ts` to disk-backed WAL SQLite with concurrent read/write and unindexed JSON query benchmarks; add Biome or ESLint+Prettier to CI.

### Strategic / Roadmap-Enabler Improvements
1. **Row-Level `where` Filters in `access.read` / `update` / `delete`:** Currently `collection.access.read` returns only a boolean. Returning a `where` constraint (e.g., `{ visitor: { eq: visitor.id } }`) is **essential** for `ROADMAP.md`'s Shop plugin (customer Orders) and multi-tenant/visitor-owned content.
2. **Scoped Atomic Transaction Primitive on `HookContext`:** `ROADMAP.md` specifies reserving stock in one SQLite transaction during Shop checkout. Exposing a permission-gated `ctx.transaction` / atomic conditional-update helper (and letting `Endpoint` handlers run "as caller" rather than always elevated `system`) unblocks safe transactional modules.
3. **BraceML Type-Checking Pipeline:** With 42 BraceML templates in `apps/admin`, compile-time template checking is now a major maintainability gap. Adding a lightweight `braceml-check` pre-processor (emitting source-mapped `.svelte` for `svelte-check`) will restore full Svelte 5 template type safety without abandoning BraceML.

---

## 5. What brace-cms Already Does Well

- **Strong core discipline:** Parameterized SQL throughout, SQLite `WAL` + `foreign_keys = ON` + `json_valid(...)` checks, async `scrypt` + `timingSafeEqual` + SHA-256 hashed tokens/keys, `HttpOnly`/`SameSite=Lax` admin cookies, and virtually zero `{@html}` sinks in the admin UI.
- **Impressive API test breadth:** 545 passing tests including `@tanstack/oracles` property-based lifecycle testing, real local SMTP tests, query-plan assertions, and CI jobs covering Docker, single-file build, `@brace-cms/create`, and Playwright E2E.
- **Documentation & example parity:** Guides, `examples/docker`, and `apps/site` are unusually accurate and kept in sync with the codebase.
