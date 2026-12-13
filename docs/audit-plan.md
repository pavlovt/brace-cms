# Plan: fixing the findings of the 2026-12-13 audit

*Made 2026-12-13 from [audit.md](audit.md) (audited at `ad4f319`), checked against `9bf24bb`.*

## Checked against the code

About ten of the audit's claims were checked by reading the code. Most hold; a few need correcting:

| Audit item | Holds? | Note |
|---|---|---|
| 1 Preview tokens | Yes | `preview.ts` signs only the expiry; `canRead` passes every `preview` principal. |
| 2 `sort=constructor` | Yes | `system` is a plain object (`app.ts:1876`); `system['constructor']` is truthy and goes into the SQL. |
| 3 Release publish | **Partly** | `/api/releases/*` already takes the role's `releases` permission (`app.ts:1421`). Still open: a function `access.publish` rule on a collection and validation are not run per item. **Medium**, not High. |
| 5 `X-Forwarded-For` | Yes | `audit.ts:118` takes the leftmost hop. |
| 6 SSRF | **Partly** | Webhooks: yes (redirects are already `manual`). WordPress: the importer runs only from the CLI, on a file the operator chose. **Medium**. |
| 7 Indexes | Yes | `versions`, `schedules` and `webhook_deliveries` have some indexes already; check each table before adding. |
| 8 `media.find` N+1 | Yes | `app.ts:631`, `app.ts:739`. |
| 10 `VACUUM INTO`, TEMP triggers | Yes | `backup.ts:26`, `references.ts:121`, `search.ts:118`. |
| 15 Shutdown | **Partly** | Watch mode handles SIGINT/SIGTERM (`cli.ts:171`), but it kills the child: nothing drains or closes the database. |
| 16 `sharp` peer, S3 scaffold | Yes | |
| XSS `embed.html` | Yes | `richtext.ts:174`. |

Before starting each work package, re-read the cited lines: the audit quotes line numbers from `ad4f319`.

## Models and effort

| Model | Use for |
|---|---|
| **Opus 5.5** | Security design, concurrency and transactions, anything whose mistakes are silent. Also the review after each security or data package (`opus-review`). |
| **Sonnet 5.5** | Changes the package spells out: tests, packaging, UI fixes, indexes (`sonnet-work`). |
| **Haiku 5.5** | Read-only sweeps only (`reader`), such as listing every physical CSS class in `ui/`. Never for edits. |
| Fable 5.2 | Not needed for any package here. |

Effort is Claude Code's setting: `low`, `medium`, `high`, `xhigh` (`max` is not needed for any package). For each package, "Model / effort" names who implements it. Where a review is listed, run `opus-review` at `high` on the diff before committing.

## How each package is done

Each package below is one commit on `main` and follows the repo's rules:

- Bug fixes first get a test that fails, then the fix.
- Each commit adds a root `CHANGELOG.md` line under `## Unreleased` (naming API, admin, CLI or schema), plus a changeset and `pnpm changeset version`, in the same commit.
- Before committing, run `pnpm check` and `pnpm test`. For admin packages, also run `pnpm build` then `pnpm e2e`.

## Phase 0: make the admin checkable (do first)

### WP-01 Admin type-check and `ApiResult` narrowing (audit 12)
- Fix the unnarrowed `ApiResult<T>` `.data`/`.status` uses in `routes/[collection]/[id]/+page.server.ts` and `routes/login/+page.server.ts`.
- Add `"check": "svelte-kit sync && tsc --noEmit"` to `apps/admin/package.json`, so the root `pnpm check` and CI pick it up.
- `svelte-check` for BraceML templates stays out. It belongs in the braceml repo (BUGS.md, playground bug 4).
- **Model / effort:** Sonnet 5.5, `medium`.
- **Done when:** `pnpm check` runs the admin and passes.

## Phase 1: security (apps/api)

### WP-02 Field access in `sort`/`q`, `sort=constructor`, MCP ids (audit 2, MCP row)
- `Object.hasOwn(system, sortName)`, or make `system` a `Map`.
- Answer `400` for `?sort=` on a field that has `access.read`.
- Leave `?q=` out of the query when the `useAsTitle` field has `access.read`.
- In `mcp.ts`, refuse ids that are routes (`events`, `access`, …) or use `encodeURIComponent` plus a route check.
- **Model / effort:** Sonnet 5.5, `medium`. Review: `opus-review`.

### WP-03 Scoped preview tokens (audit 1)
- New token payload `{ collection, id, site, exp }`, base64url JSON plus HMAC. Old `bp_<expiry>` tokens stop working, but they last only 1 hour.
- The principal becomes `{ type: 'preview', collection, id, site }`. `readRule`/`canRead` allow drafts only for that entry. `populate` gives preview principals published data only for relations.
- `previewLink` checks `can('read', …)` and `can('update', …)` on the entry itself, not just `writersOnly`.
- Revocation: a "rotate preview secret" admin action that replaces `preview_secret` (no per-token store).
- Add `preview.test.ts` with tampering, expiry, another collection, another entry and another site.
- **Model / effort:** Opus 5.5, `high`. Review: `opus-review`.

### WP-04 Release publish runs the per-entry rules (audit 3, Medium)
- In `releases.apply`, before `change()`, for each item:
  - run the collection's `access.publish` rule for the caller;
  - run `validate()`, `checkRelations()` and `validateCustom()` on `row.data`.
- Answer `409`/`422` with the failing items, as `unready` does now. Nothing is published if one item fails.
- **Model / effort:** Opus 5.5, `medium`. Review: `opus-review`.

### WP-05 Sharp hardening (audit 4)
- `limitInputPixels` on every `sharp()`, and a pixel ceiling in `imageInfo()` at upload time (`413`).
- `coverCrop` extracts before it upscales, or clamps the intermediate size.
- A small semaphore (for example 2 at once) around variant work.
- `.tmp` names use `randomUUID()` and are unlinked in `finally`. Failed writes must not count against `maxCachedVariants`.
- Add tests for `makeVariant` with real `sharp` on tiny extreme-aspect images, which the audit lists as missing.
- **Model / effort:** Sonnet 5.5, `high`. Review: `opus-review`.

### WP-06 Proxy headers and client address (audit 5 except brace-auth, MCP & Proxy row)
- `addressOf`: with `trustProxy`, take the rightmost hop (or the hop `trustProxy: n` names). Without it, ignore the header unless the admin is calling in-process.
- `server.ts`: set `ADDRESS_HEADER`. Set `x-forwarded-proto` only when `trustProxy` is on.
- `outside.ts` `crossOrigin()`: compare scheme as well, and accept `Sec-Fetch-Site`.
- Swap the limiter maps' O(N) sweep for a bounded LRU (insertion-ordered `Map`, no dependency).
- **Model / effort:** Opus 5.5, `high`. Review: `opus-review`.

### WP-07 brace-auth fixes (audit 5 admin login, Auth Lifecycle row) — in `D:\work\small\brace-auth`
- Per-IP limits on `/login` and `/login/code`, alongside the per-email ones.
- `/setup`: count users inside `BEGIN IMMEDIATE` before hashing.
- OAuth: a constant dummy hash instead of `"" ?? dummyHash`.
- Check the token's format before `scrypt`.
- Enabling or disabling 2FA and removing a passkey or provider: ask for the password (or a recent sign-in) and revoke the account's other sessions.
- Tests are in brace-auth's own suite. Then `npm publish` (you do this), bump `brace-auth` in `apps/api/package.json`, `pnpm install`, check, test, commit.
- **Model / effort:** Opus 5.5, `high`. Review: `opus-review`.

### WP-08 `safeFetch` against SSRF (audit 6, Medium)
- One helper in `apps/api/src/safe-fetch.ts`:
  - resolve the host with `node:dns`;
  - refuse loopback, link-local, RFC1918, ULA, CGNAT and metadata addresses;
  - connect to the resolved IP (`node:https` `lookup` option pins it), with redirects refused or re-checked.
- An option `webhooks.allowPrivate` for intranet setups.
- Used by webhooks, the WordPress image download and oEmbed fetches.
- No new dependency (the `undici` package's `Agent` would be one).
- **Model / effort:** Opus 5.5, `high`. Review: `opus-review`.

### WP-09 XSS, SVG, headers, backup downloads (XSS & Content row)
- Sanitize `embed.html` in `renderRichText`: an allow-list of iframe hosts per provider, or the embed's stored URL rendered as an `<iframe>` built by brace-cms.
- Serve SVG uploads with `Content-Security-Policy: sandbox` and `Content-Disposition: attachment` unless they are asked for as images.
- Baseline headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: SAMEORIGIN` on the admin.
- Write an audit row for `GET /api/backups/:name`.
- Encrypting secrets at rest (`CMS_SECRET`) is a separate decision; see decision 5 below.
- **Model / effort:** Opus 5.5, `medium`.

## Phase 2: data layer

### WP-10 Indexes (audit 7)
- `uniq_*` and `slug` indexes get the `published` column, or a second partial index for the published copy. Check with `EXPLAIN QUERY PLAN` in the existing query-plan tests.
- The `parent` of `tree: true` collections is indexed.
- Add the missing lookup and purge indexes on `release_items`, `redirects`, `webhook_attempts`, `visitor_sessions` and `automation_runs`. Check each against `db.ts` first; some exist.
- Match the `DESC` order in the index. `bench.ts:119` also fails on `TEMP B-TREE FOR LAST TERM OF ORDER BY`.
- The index reconciler (`db.ts:712`) has to drop indexes whose definition changed.
- **Model / effort:** Sonnet 5.5, `high`.

### WP-11 Batched `populate` (audit 8, first half)
- `prefetch()` collects `upload` ids and loads them with one `media.findMany`.
- Batch `treePath()` ancestors.
- Run `hideFields()` before `populate()`. Test that hidden relations are not loaded.
- **Model / effort:** Sonnet 5.5, `high`.

### WP-12 Referenced media can't be deleted (audit 8, second half)
- `entry_refs` also records `upload` ids.
- `DELETE /api/media/:id` answers `409` with the entries using the file. See decision 2 below.
- The admin shows those entries.
- **Model / effort:** Sonnet 5.5, `high`.

### WP-13a Transactions and admin `If-Match` (audit 9, part)
- Wrap `trash.purge()`, `visitors.forget()` and multi-table deletes in `atomically()`.
- Have the admin's `unpublish`, `restore` and `stage` actions send `If-Match`.
- **Model / effort:** Sonnet 5.5, `high`.

### WP-13b Revision counter and atomic `PATCH` (audit 9, rest)
- Add an integer `revision` column to `entries` (migration), raised on each write. `ETag`/`If-Match` use it. For one release, still accept an `updated_at` ETag.
- Move the merge, the conflict check, `freeSlug`, `checkRelations` and `finish()`'s database writes (versions, redirects, webhook rows) inside `atomically()`. Async hooks stay before it, and the transaction re-checks the revision they saw.
- Test two writes inside 1 ms, and a `PATCH` racing a `PATCH`.
- **Model / effort:** Opus 5.5, `xhigh`. Plan it first with `opus-plan`; review with `opus-review`.

### WP-14 Backups off the event loop; self-healing derived tables (audit 10)
- `VACUUM INTO` runs in a `worker_threads` worker with its own `DatabaseSync`.
- Add `DELETE /api/backups/:name` and a `backups.keep` limit (see decision 3).
- `entry_refs` and `entries_search` keep a stamp: `PRAGMA data_version` at close, or a `settings` row CLI commands set. On start, rebuild when it doesn't match.
- The CLI's `rename` command marks the database dirty.
- **Model / effort:** Opus 5.5, `high`.

### WP-15 Schema validation bugs (audit 11, Versions & Webhooks row, validateCustom)
- Don't default `{}`/`[]` or check `minRows` when `condition` is false.
- Fix the `strict_object` classification (`null` reported as "Unknown field").
- Required `many` relations and uploads reject `[]`.
- `validateCustom` also reaches localized nested fields, and skips fields whose condition is false.
- This is a schema package fix with a behaviour change (`[]` is refused), so it is a minor version bump.
- **Model / effort:** Sonnet 5.5, `high`.

### WP-16 Retention and webhook payloads (Versions & Webhooks row)
- Prune `publish` versions and `webhook_deliveries` past a limit (see decision 3).
- Anchor the 10-minute autosave squash to the first autosave of a run, so it can't slide for hours.
- `webhooks.emit` drops fields with `access.read`.
- **Model / effort:** Sonnet 5.5, `high`.

## Phase 3: CLI and packaging

### WP-17 Packaging and CLI footguns (audit 16, CLI & Create row)
- `sharp` becomes an optional `peerDependency`. Add `CHANGELOG.md` to `files`.
- In the scaffold, `storage: process.env.S3_BUCKET ? {…} : undefined`.
- `cli.ts:198`: use `try/await` so throws from `defineConfig` are reported.
- Treat an empty `CMS_DB` or `PORT` as unset, and strip a trailing slash from `CMS_API_URL`.
- Add `--host`/`HOST`.
- The scaffold's `tsconfig` uses `"moduleResolution": "NodeNext"`. Check that the generated project still type-checks in `packages/create` tests.
- **Model / effort:** Sonnet 5.5, `medium`.

### WP-18 Graceful shutdown (audit 15)
- `start`/`run`: on SIGINT/SIGTERM, `server.close()`, wait for connections up to 10 s, then `cms.close()`. The watch parent forwards the signal instead of `child.kill()` plus `exit`.
- `cms.close()` stops the webhook and scheduler timers (an `onClose` list inside `createApp`). The timers check `db.isOpen`.
- One-shot commands close the database in `finally`.
- **Model / effort:** Sonnet 5.5, `high`.

### WP-19 `build --binary` (audit 17)
- Check for `postject` and create directories before copying `process.execPath`, and remove the copy on failure.
- Leave `import.meta.url` alone in `app.mjs`.
- For `--binary`, resolve the optional peers from `cwd` with `createRequire`, or warn at build time which of them won't load.
- **Model / effort:** Sonnet 5.5, `high`.

## Phase 4: admin

### WP-20 Editing data loss (audit 13)
- `RichTextEditor` takes `disabled` and calls `editor.setEditable(!disabled)`.
- `use:enhance` handles `result.type === 'error'` with a toast and keeps the form.
- Autosave shows `body.issues`, retries on `online`/focus, and switching locale tabs keeps invalid JSON with an error.
- The lock state comes from `+page.server.ts`, so a locked entry is read-only on first paint.
- Add e2e tests for each.
- **Model / effort:** Sonnet 5.5, `high`. Review: `opus-review`, because these bugs lose data.

### WP-21 RTL: logical CSS in `ui/` (audit 14, part)
- First, `reader` (Haiku 5.5) lists every physical class (`left|right|ml-|mr-|pl-|pr-|text-left|text-right|side="left"`) in `apps/admin/src`.
- Then replace each with its logical form (`start`/`end`, `ms`/`me`, `ps`/`pe`, `text-start`).
- Check `ar` with e2e screenshots.
- **Model / effort:** Sonnet 5.5, `low`; the sweep is Haiku 5.5, `low`.

### WP-22 Localized validation messages (audit 14, part)
- Schema issues carry a code plus parameters, and Paraglide turns them into `en`/`bg`/`ar` messages.
- New `bg`/`ar` strings need a native check, as before.
- **Model / effort:** Sonnet 5.5, `medium`.

### WP-23 Keyboard and small UI gaps (audit 14 rest, Admin UI & A11y row)
- Focal point: arrow keys move it. `Enter`/`Space` no longer set `(0, 0)`.
- Move buttons out of `<summary>` in `SchemaFields`. Add roving `tabindex` to the rich text toolbar.
- Replace `confirm()`/`prompt()` with `AlertDialog`. Check `fetch()` results and add `busy` states.
- Fix the Svelte reactivity warnings in `FieldInput` and `EntryFields`.
- **Model / effort:** Sonnet 5.5, `medium`.

### WP-24 Splitting `FieldInput.svelte` and the entry page (optional)
- A pure refactor under the global "simplifying" rules: e2e tests pass unchanged, one split per step.
- Only do it if WP-20 to WP-23 found the files hard to work in.
- **Model / effort:** Sonnet 5.5, `high`.

## Phase 5: tests, benchmarks, CI

### WP-25 Missing tests and wall-clock sleeps
- Vitest for `cli.ts`: argument parsing, env handling and exit codes, by spawning `node dist/cli.js`.
- `preview.ts` and `makeVariant` tests are done in WP-03 and WP-05.
- Replace `setTimeout` sleeps in `app.test.ts` and e2e with `vi.waitFor`, fake timers or `expect.poll`.
- **Model / effort:** Sonnet 5.5, `medium`.

### WP-26 Benchmarks
- Run `bench.ts` against a file-backed WAL database in a temp folder.
- Add concurrent reads during writes, an unindexed JSON `where`, auth and publish workloads.
- **Model / effort:** Sonnet 5.5, `medium`.

### WP-27 Linter and formatter (needs decision 4)
- If yes: Biome (one dev dependency), with config matching the current tabs and quotes. Add a `lint` script and a CI step.
- Make the first formatting run its own commit.
- **Model / effort:** Sonnet 5.5, `low`.

## Phase 6: roadmap enablers (design first, not fixes)

These change public API, so each one starts with `opus-plan` and gets your approval before any code. They fit best with the shop plugin work, not this round.

- **S1 Row-level `where` from `access.read/update/delete`.** `opus-plan` at `xhigh`, then Sonnet 5.5 at `high`, then `opus-review`.
- **S2 `ctx.transaction` and endpoints that run as the caller.** Same chain.
- **S3 BraceML type-checking.** Belongs in the braceml repo, not here.

## Order and dependencies

1. **WP-01**: admin work needs `check`.
2. **WP-02, WP-03, WP-05, WP-06**: the live security holes. They are independent; one at a time, since all of them touch `app.ts`.
3. **WP-04, WP-08, WP-09**, then **WP-07** in brace-auth. WP-07 can run in parallel, since it's another repo.
4. **WP-15**, then **WP-10, WP-11, WP-12, WP-13a**, then **WP-13b** (the riskiest), then **WP-14, WP-16**.
5. **WP-17, WP-18, WP-19**.
6. **WP-20**, then **WP-21, WP-22, WP-23**; **WP-24** if wanted.
7. **WP-25, WP-26, WP-27**.

Version sizes, per the global rule (pre-1.0, so breaking changes are minor): WP-03, WP-12, WP-13b and WP-15 are minor, because behaviour changes for clients. The rest are patches.

## Decisions needed before the package that uses them

1. **WP-03:** preview links made before the upgrade stop working. They last 1 hour, so I'd accept it.
2. **WP-12:** deleting a used file: refuse with `409` (recommended), or allow it with `?force=1`?
3. **WP-14, WP-16:** retention defaults. Recommended: keep 50 publish versions per entry, webhook deliveries for 30 days, and the last 14 backups. Each can be set in config.
4. **WP-27:** add Biome as a dev dependency, or no linter?
5. **WP-09:** encrypt `totp_secret`, `preview_secret` and webhook secrets with a `CMS_SECRET` key? It adds a required setting for anyone who turns it on; recommended as opt-in, later.
6. **WP-13b:** the `revision` column migration is one-way (older versions ignore the column, so a downgrade still works).
