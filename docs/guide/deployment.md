# Deployment

Running brace-cms on a server, keeping backups, and upgrading.

## What it needs

- Node 24 or later. SQLite is Node's own `node:sqlite`, so there is nothing native to build.
- One process and one folder: the database, `uploads` and `backups` live next to each other.
- Optionally [sharp](media.md#resized-images), for resized images. It is an optional peer dependency of
  `@brace-cms/cms`: install it in your project (`npm install sharp`) and pnpm finds it too. Without it the original
  image is sent and brace-cms says so once.

## Options

```sh
npx brace-cms --port 8080 --db /var/lib/cms/cms.db
```

| Option | Environment | Default |
|---|---|---|
| `-c, --config <file>` | | `cms.config.ts`, `.mts`, `.js` or `.mjs` |
| `-p, --port <port>` | `PORT` | `4000` |
| `--host <address>` | `HOST` | every address. `dev` always listens on this computer only. |
| `--db <file>` | `CMS_DB` | `data/cms.db` |
| | `CMS_API_URL` | `http://127.0.0.1:<port>`. A trailing slash is removed. |
| | `ORIGIN` | Taken from the request. Set it if a proxy changes the host. |

The admin and the API share one port: the API under `/api`, files under `/uploads`, the admin
everywhere else. An environment variable that is set but empty counts as unset.

## Environment variables

These are the variables brace-cms reads itself. All are optional.

| Variable | Type | What it does |
|---|---|---|
| `CMS_DB` | text | The database file. |
| `PORT` | port | The port to listen on. |
| `HOST` | text | The address to listen on. |
| `CMS_API_URL` | url | The address the admin calls the API at. |
| `ORIGIN` | url | The admin's public address, when a proxy changes the host. |
| `BODY_SIZE_LIMIT` | text | The largest request body the admin accepts (bytes, or with a `K`, `M` or `G` suffix). Set from `media.maxSize` unless you set it. |
| `ADDRESS_HEADER`, `PROTOCOL_HEADER`, `HOST_HEADER`, `XFF_DEPTH` | text, number | What to trust behind a proxy; set from `trustProxy` unless you set them. See [behind a proxy](#behind-a-proxy). |
| `NODE_ENV` | text | `production` on a live server; `dev` refuses to run with it. |

A config reads its own variables (a storage key, an SMTP password, a sign-in secret) with `process.env`. Declare them in
`env`, and the server checks them when it starts, with the cache purge tokens (`CLOUDFLARE_API_TOKEN`,
`FASTLY_API_TOKEN`, the `tokenEnv` you chose, and each `{env:NAME}` in a purge's headers), which are required once a
purge is configured:

```ts
export default defineConfig({
  env: {
    S3_SECRET: { required: true, secret: true, description: 'Key of the media bucket' },
    SHOP_URL: { type: 'url', required: true },
    RATE_LIMIT: { type: 'number' },
  },
  media: { storage: { type: 's3', bucket: 'media', accessKeyId: process.env.S3_ID!, secretAccessKey: process.env.S3_SECRET! } },
  collections: [],
});
```

A module declares what it needs the same way, so installing it tells you what to set:

```ts
export const maps = { name: 'maps', env: { MAPS_KEY: { required: true, secret: true } } };
```

A declaration has `type` (`string`, the default, `number`, `boolean`, `url`, `port`, `email` or `json`), `required`,
`secret` and `description`. A name is capital letters, digits and `_`. A variable declared by the config and by modules
must have one type.

| Type | Accepts |
|---|---|
| `number` | a finite number |
| `boolean` | `true`, `false`, `1` or `0` |
| `url` | an `http` or `https` address |
| `port` | a whole number from 1 to 65535 |
| `email` | an address such as `name@example.com` |
| `json` | text that parses as JSON |

**At boot** the server checks every variable it knows: the ones above, the purge tokens, and what `env` and the modules
declare. It refuses to start, with one error that lists every problem and where each variable is declared, when a
required variable is not set (an empty one counts as not set) or a variable that is set doesn't fit its type. A variable
that is optional and not set is fine. It also stops when a value the config needs is empty, such as a storage key or a
sign-in provider's secret read from a variable that isn't set. The error names the variables and never shows a value, so
it is safe to keep in logs.

Mark a variable `secret` when its value mustn't be shown: the checks say a secret's name and whether it is set, never
its value or its length. A variable that isn't secret may have its value shown. A name that looks like a secret (it has `key`, `secret`, `token`, `password` or the like in it) is treated as secret unless you declare `secret: false`.

## Checking a deploy with `brace-cms doctor`

`brace-cms doctor` checks, from the machine that will run the server, that what the config promises is there. It reads
the config and the environment the way `start` does, takes `--config` and `--db` like the other commands, and changes
nothing: no mail is sent, no file is uploaded, nothing is purged and a database that doesn't exist is not created.

```bash
npx brace-cms doctor
```

```
ok    environment    14 variables checked, and the values the config needs are set
ok    database       /srv/app/data/cms.db is writable: its folder is, and a write lock can be taken
skip  storage        local; /srv/app/data/uploads is writable
ok    email          smtp.example.com answered with STARTTLS and took the login; no message was sent
ok    webhook build  https://api.example.com answered 405
FAIL  cache purge    cloudflare: https://api.cloudflare.com refused the credentials (403); the token may be wrong, or may lack the right to read the zone
```

Each check stands alone, so one failure doesn't hide the others. A line starts with `ok`, `warn`, `FAIL` or `skip`; a check
for something the config doesn't use is skipped.

| Check | What it does |
|---|---|
| `environment` | The boot check of [the variables above](#environment-variables): every required variable is set and every one fits its type, and the values the config needs (storage keys, the SMTP host, sign-in secrets) are not empty. Values are never printed. |
| `database` | The folder is writable and a write lock (`BEGIN IMMEDIATE`, then `ROLLBACK`) can be taken. Without a database file yet, it checks that the folder can hold one and leaves it for the server to create. It fails when the server or a backup holds the lock for more than 3 seconds. |
| `storage` | With S3, one signed read of a file that isn't there: a "not found" shows that the bucket answers and takes the keys; a refusal or no answer fails. With local storage, it checks that the uploads folder is writable and skips the rest. |
| `email` | With `email` in the config, connects to the SMTP server, greets, encrypts and logs in as sending does, and says `QUIT`. |
| `ai` | With `ai` in the config, whether the provider's key variable is set. The key is optional, so a missing one is a `warn`, not a failure: the server starts and the AI buttons say there is no key. |
| `webhook <name>` | A `HEAD` request to each enabled webhook, within 5 seconds, under the same rules as a delivery (`webhooks.allowPrivate`; no redirect is followed). Any HTTP answer, a `405` included, counts: it checks that the address is reachable, not that it accepts the event. Only the address's host is printed. |
| `cache purge` | With `cache.purge`, one read that needs the credentials: the Cloudflare zone with the token, the Fastly service with the key, or a `HEAD` of your own address with the configured headers. It never purges. A `401` or `403` fails. The Cloudflare and Fastly reads need a token that may read the zone or the service as well as purge it. |

The exit code is `0` when every check passed, warned or was skipped, `1` when one failed, and `2` when doctor could not run: no
content model, one that doesn't load, or a wrong argument. `--json` prints the results as a list of
`{ check, ok, detail }` (and `skipped: true` or `warn: true`) for other tools to read.

Run it before you deploy or restart, in CI with the production variables, or after changing a secret:

```yaml
- run: npx brace-cms doctor --db ./data/cms.db
  env:
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
```

It makes real calls to your bucket, mail server, webhooks and CDN, from where it runs, so a firewall that only lets the
server out will fail them from anywhere else. The database check is only about the file at `--db` or `CMS_DB`.

## Environment status in the admin and over the API

`GET /api/configuration/environment` says what the running server sees, so a deploy can be checked without a shell.
It is for admins and for API keys made with `environment: true`; the option opens this route and nothing else, and
any other key, an editor, or a call without a token is refused (`403`, or `401` without a token). The **Environment**
tab under Configuration in the admin shows the same data, to admins only and read-only: the variables with where each
is declared, its type, whether it is required or secret and whether it is set, the values the config needs, and the
effective feature flags. A secret shows "Hidden", never its value or length. In the admin, a key is given the option
with the checkbox "Allow reading the environment status" on the API keys page.

It returns `{ version, nodeEnv, variables, config, settings }`:

- `variables`: each variable the server declares (its own, the config's `env`, modules and the cache purge), with
  whether it is set, whether it fits its type, and the problem if not. The value is shown only for a variable that
  isn't marked `secret`. For a secret, neither the value nor its length is ever returned.
- `config`: the values the config needs, such as storage keys, with only `set` true or false, never the value.
- `settings.flags`: the feature flags, as `GET /api/flags` gives them to the caller: a key made for the
  environment sees the `public` flags; an admin sees all of them.

Variables that nothing declares are never listed, so the rest of the process environment stays out of the answer.
The response is `Cache-Control: private, no-store` and has no cache tags.

## Comparing two deployments with `brace-cms config diff`

```sh
CMS_TOKEN_A=... CMS_TOKEN_B=... brace-cms config diff https://staging.example.com https://www.example.com
```

The command reads `GET /api/configuration/environment` of both servers and says where they differ, so drift between
staging and production shows before a release. The addresses are the servers' own, with or without `/api` and a
trailing slash; both must be `http` or `https`, without a user name or password.

**Tokens.** The token of the first server is read from `CMS_TOKEN_A` and the second from `CMS_TOKEN_B`; they are never
taken from the command line (it would show in the process list and the shell history) and never printed. Use an
API key made with `environment: true`, which opens only this route, or an admin session token. A key for the
environment sees only the `public` flags, so compare like with like: two keys, or two admin tokens.

**What is compared**, by name:

- variables that only one server declares;
- a variable that is set on one server and missing on the other, or valid on one and not the other;
- the value of a variable that is not a secret, with both values printed;
- the config values that are set on one server and missing on the other (`email.host`, `media.storage`, ...);
- feature flags whose value differs or that only one server has, with both values.

A secret is compared only by whether it is set and valid; its value is never read, compared or printed. The version of
brace-cms and `NODE_ENV` are shown as information when they differ, and don't make the run fail. Each server is
named by its host in the output (`A (host)` and `B (host)` if both are the same). Variables that differ by design,
such as `PORT` or `CMS_DB`, are left out with `--ignore NAME`, which may be repeated; nothing is ignored by default.
`--json` prints the structured result instead of the lines.

```text
staging.example.com and www.example.com differ in 3 places.

Variables
  SITE_NAME: staging.example.com = Shop (staging), www.example.com = Shop
  SMTP_PASS: missing in staging.example.com, set in www.example.com

Flags
  checkout: staging.example.com = true, www.example.com = false
```

**Exit codes**, for a CI job: `0` when the two are the same, `1` when they differ, `2` when the command could not run
(a token is missing, an address is wrong, a server can't be reached within 10 s, answers with a redirect, is not a
brace-cms server, or refuses the token: `401` and `403` mean the key needs `environment`). In CI, keep the tokens
in the secrets of the job:

```sh
brace-cms config diff "$STAGING_URL" "$PRODUCTION_URL" --ignore PORT --ignore CMS_DB
```

The servers must run a brace-cms that has the environment status (the route above). The command connects to private addresses too, as you typed them.

## Stopping

On `SIGINT` (Ctrl+C) and `SIGTERM` (what `docker stop` and most hosts send) the server stops taking new
connections, lets the requests under way finish for up to 10 seconds, ends what is still open, then closes the
database, which folds the write-ahead log back into `cms.db`, and exits. A second signal changes nothing. On
Windows only Ctrl+C reaches the program; `taskkill` ends it at once. `brace-cms dev` passes the signal on to the
server it started and waits for it. The commands that run once (`seed`, `import`, `export`, `backup`, `rename`) close
the database before they exit.

## Docker

[`examples/docker`](https://github.com/pavlovt/brace-cms/tree/main/examples/docker) holds a Dockerfile to copy
into your project, next to `package.json` and `cms.config.ts`. It is a template, not a published image: it
installs your project's `@brace-cms/cms` and starts it on port 8080, with the database, uploads and backups in
`/data`.

```sh
docker build -t my-cms .
docker run -d -p 8080:8080 -v cms-data:/data my-cms
```

The volume is what keeps your content: without it a new container starts empty. Run one container
per database, never two on the same volume. The image runs as the unprivileged `node` user.

### Fly.io

Copy `fly.toml` next to the Dockerfile, change `app`, then:

```sh
fly launch --no-deploy --copy-config
fly volumes create cms_data --size 1
fly deploy
```

It keeps one machine running with the volume at `/data`. Open the admin yourself first: the first account
is made by whoever gets there first.

### Railway

Deploy the folder with the Dockerfile, add a volume mounted at `/data`, and set `ORIGIN` to the public
address. Railway sets `PORT` itself, which brace-cms reads.

### Litestream

On a host whose disk is lost on every deploy, [Litestream](https://litestream.io) can copy the database to a
bucket as it changes and restore it at start. Use `Dockerfile.litestream` and `litestream.yml` from the example,
and set `LITESTREAM_REPLICA_URL` (`s3://bucket/path`) and the bucket's keys in `LITESTREAM_ACCESS_KEY_ID` and
`LITESTREAM_SECRET_ACCESS_KEY`. Keep the files in a [bucket](media.md#object-storage) too, or on a volume, since
Litestream copies only the database. Restoring writes the replica's last copy, so changes in the last second or
so can be lost.

The example files have not been run against Fly.io, Railway or a real replica; the plain Dockerfile is built
and started by the project's CI.

## One file, or one executable

`brace-cms build` writes `app.mjs`: your content model, the API and the admin in a single file, with the admin's
own files inside it.

```sh
npm install --save-dev esbuild
npx brace-cms build            # app.mjs
node app.mjs --port 8080       # on a server that has Node 24, and nothing else
```

The server reads `--port` or `PORT`, `--host` or `HOST`, and `--db` or `CMS_DB`, and stops as described under
[Stopping](#stopping). The database, `uploads` and `backups` stay files next
to where it runs, so copy `app.mjs` and keep the `data` folder. `sharp`, if you use it, is not in the file:
install it where the file runs (`node app.mjs` looks in the `node_modules` next to it, as any file does). `build` takes `--out <file>` and the usual `--config`.

With `--binary` the result is one executable that needs no Node install:

```sh
npm install --save-dev esbuild postject
npx brace-cms build --binary   # brace-cms-app (brace-cms-app.exe on Windows)
./brace-cms-app --port 8080
```

It is a copy of the Node that runs `build`, with `app.mjs` written into it using Node's
[single executable applications](https://nodejs.org/api/single-executable-applications.html), so it is about
100 MB and runs on the operating system and processor that built it. Build for each system on that system.
Single executable applications are still experimental. A program built with Node 26 stops at start with
`No such built-in module: data:`, so build it with Node 24. On macOS the build signs the result ad hoc;
to ship one to other Macs, or one for Windows without a SmartScreen warning, sign it yourself.

The program looks for `sharp`, `@simplewebauthn/server` and `oauth4webapi` in the `node_modules` of the folder it
is started in, and `build --binary` warns for each of them that it can not find from where it runs. `build` makes the
folder of `--out` if it is missing, and removes the half-made copy of Node if it fails; it checks for postject
before it copies anything.

esbuild and postject are optional: `brace-cms build` asks for them only when it runs, and `npx brace-cms`
doesn't need them. A content model that reads files at run time (`readFileSync('./x.json')`) needs them
next to the program, since only what it imports goes in.

## Writes and a power cut

brace-cms sets SQLite's `synchronous` to `NORMAL`, which SQLite recommends with its write-ahead log: a crash of
the process or a restart loses nothing, but a sudden power cut or kernel crash can lose the last few commits
(never corrupt the database). For a server where that matters more than speed, ask for the stricter setting:

```ts
database: { synchronous: 'full' },
```

It also waits up to five seconds for a locked database, so `brace-cms import` against the file of a running
server waits instead of failing at once.

## The address of the admin

`url: 'https://cms.example.com'` is the address people reach the admin at. Emailed links (a
[password reset](access.md#forgot-password-and-sign-in-links)) are made from it.

## Slow requests

The server logs a warning for a request that takes more than 100 ms (its method and path, and the slowest statement it ran) and for a database
statement that takes more than 50 ms (with its SQL). Both are hints: a slow statement usually wants an
[`index: true`](content-model.md) on the field it filters or sorts by. Clearing out old trash, audit rows,
versions and automation runs is done 500 rows at a time, so it never holds up requests.

## Behind a proxy

Put brace-cms behind a proxy that handles TLS, such as Caddy or nginx, and set `trustProxy: true`
in the config. Without it brace-cms ignores `X-Forwarded-For`, `X-Forwarded-Proto` and
`X-Forwarded-Host`, even from a proxy on the same machine, so the admin takes the page for plain
HTTP: signing in fails with "Cross-site POST form submissions are forbidden" and the session cookie
is not marked secure. Allow request bodies as large as your upload limit (20 MB by default).

With `trustProxy`, the proxy must set `X-Forwarded-For` and `X-Forwarded-Proto: https`, and replace
any such header the client sent. brace-cms reads them from the right: `true` trusts one proxy
(the last address in `X-Forwarded-For`), and a number such as `trustProxy: 2` trusts that many, for
a CDN in front of your own proxy. A site's `domains` are matched on `X-Forwarded-Host` the same
way, so set it too when you use them.

The [audit log](access.md#audit-log) and the rate limits of forms and visitors use the client's
address from `X-Forwarded-For`; without `trustProxy` every request seems to come from the proxy.
Only turn it on when nothing can reach brace-cms except through the proxy, or anyone could send a
made-up address.

The first admin account is made by whoever opens the admin first, so open it yourself before the
server is reachable from outside.

## Calling the API from other sites

Pages on another domain can't read the API from the browser until you list their origins:

```ts
cors: { origins: ['https://www.example.com', 'http://localhost:5173'] },
```

This covers `/api` and `/uploads`. Such pages read public collections without a token, or send an API
key in the `Authorization` header. A key in a web page can be read by anyone, so give it only what
the public may have. Cookies are never accepted across origins. Servers and build steps that call
the API aren't affected by this setting.

## Email

Forms that send email need `email: { from, smtp }` in the config; read the password from the
environment rather than writing it in the file. Check it with `brace-cms send-test-email <address>`, which sends one message, or with
[`brace-cms doctor`](#checking-a-deploy-with-brace-cms-doctor), which only connects and logs in.
See [forms](forms.md#email).

## The admin's colours

```ts
admin: {
	brandColor: '#1a7f37', // main buttons and the focus ring
	cssVariables: { light: { '--radius': '0' }, dark: { '--background': '#0b1020' } },
},
```

The text on the brand colour is black or white, whichever reads better. `cssVariables` replaces any
of the admin's CSS variables. Light and dark are switched in the admin as before.

## Backups

```sh
npx brace-cms backup              # data/backups/brace-<time>.db
npx brace-cms backup site.db      # or a file you name
```

The admin has the same under **Backups**, with downloads. A backup is a full copy of the database
made with SQLite's `VACUUM INTO`, so it is consistent even while the server is writing; the server
makes it in a thread of its own, so it keeps answering meanwhile. It doesn't include `uploads`:
copy that folder too, unless the files are in a [bucket](media.md#object-storage).

After each backup made in the admin (or with `POST /api/backups`), the oldest in the backups folder
are deleted, so that 14 are left. Set how many in the config, or `false` to keep them all:

```ts
export default defineConfig({
	backups: { keep: 30 },
	// ...
});
```

That counts every `brace-<time>.db` in the folder, those of `brace-cms backup` too, though that
command never deletes any itself. An admin can also delete one with `DELETE /api/backups/:name`.

To restore, stop brace-cms, delete `cms.db-wal` and `cms.db-shm` if they are there, copy the
backup over `cms.db`, put `uploads` back, and start it again.

The search index and the table of which entry points to which are kept up to date by the server
itself. After writing entries some other way, such as with the `sqlite3` shell, run this too, as
`brace-cms rename` does; the server then rebuilds both when it next starts:

```sql
INSERT INTO settings (key, value) VALUES ('entries_stamp', '1')
  ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1;
```

## Two-factor recovery

When nobody can log in to reset a user's two-factor login, turn it off on the server. Pass the
database with `--db` or `CMS_DB`, as for backups; the server can keep running.

```bash
npx brace-cms reset-two-factor you@example.com
```

## Upgrading

```sh
npm install @brace-cms/cms@latest
```

brace-cms updates its database when it starts, and keeps what you had: entries saved before
drafts existed, for instance, count as published. Make a backup first all the same. The changes
in each version are in the [changelog](https://github.com/pavlovt/brace-cms/blob/main/packages/brace-cms/CHANGELOG.md).

## Moving content

```sh
npx brace-cms export content.json            # the entries and the media library's rows
npx brace-cms import content.json --dry-run  # what it would create and update
npx brace-cms import content.json
```

`import` creates the entries with new ids and updates the others. It checks everything first and
writes nothing when anything is wrong. It is a data load: no hooks run, no webhooks are sent, and
`validate` functions aren't called. Users, keys, history and releases don't move, and neither do the
uploaded files: copy the `uploads` folder next to the database. For a full copy, use a backup.

## Inside your own app

`@brace-cms/cms/server` gives the same server as the command, to run in a Node app:

```js
import { createServer } from 'node:http';
import { createCms } from '@brace-cms/cms/server';
import config from './cms.config.ts';

const cms = await createCms({ config, db: 'data/cms.db', apiUrl: 'http://127.0.0.1:3000' });
createServer(cms.handler).listen(3000);
```

With Express, add `app.use(cms.handler)` after your own routes. With Hono, `app.route('/', cms.app)`
mounts the API; the admin is only a Node handler.

- The paths are `/api`, `/uploads` and, for the admin, the root. None can be moved under a prefix.
- The admin calls the API's handler in the same process, with no HTTP between them. `apiUrl` is only the address its links are built from. `admin: false` leaves the admin out.
- One admin can run in a process.
