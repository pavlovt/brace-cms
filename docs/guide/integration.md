# Adding it to an app or a site

How brace-cms fits into something you already have: an app it runs inside, an app it runs beside, or a
site in any framework that only reads from it.

## Three ways

| | What runs | Fits when | Costs |
|---|---|---|---|
| [Inside a Node app](#inside-a-node-app) | One process and one port: your app serves the API and the admin too. | The app is yours, runs on Node 24 or later, and you want one thing to deploy. | The app gives up some paths, an upgrade of brace-cms restarts the app, and the limits [below](#the-paths-it-needs). |
| [Beside an app](#beside-an-app) | `npx brace-cms` as its own process on the same server, with a proxy in front of both. | The app is not Node, or you want to restart and upgrade the two apart. | One more process to keep running, and a host name for it. |
| On a host of its own | brace-cms somewhere, and a site somewhere else: a static build, a serverless host, another company's server. | The site can't hold a database file, or several sites share the content. | The site reads over the network, so it needs the address, and [CORS](#calling-it-from-the-browser) if its pages call the API. |

The second and third are set up the same way; only the distance differs. In all three a site reads content the
same way, which is the second half of this guide: [reading content from a site](#reading-content-from-a-site).

If you are starting from nothing, [getting started](getting-started.md) is shorter.

## Inside a Node app

```sh
npm install @brace-cms/cms
```

Write a `cms.config.ts` as in [getting started](getting-started.md#describe-your-content), then make the
server from it:

```js
import { createServer } from 'node:http';
import { createCms } from '@brace-cms/cms/server';
import config from './cms.config.ts';

const cms = await createCms({ config, db: 'data/cms.db', apiUrl: 'http://127.0.0.1:3000' });
createServer(cms.handler).listen(3000);
```

This is the server `npx brace-cms` runs. Open http://localhost:3000 and create the first admin account; whoever
opens the admin first makes it, so do that before the app is reachable from outside.

`createCms` takes:

| Option | Is |
|---|---|
| `config` | The content model, as `cms.config.ts` exports it. |
| `db` | The SQLite file. Default: `$CMS_DB`, or `data/cms.db` in the folder the app is started from. |
| `uploadsDir` | Where files are kept. Default: `uploads` next to the database. |
| `admin` | `false` leaves the admin out, and the handler then serves only the API. Default: `true`. |
| `apiUrl` | The address of this server, such as `http://127.0.0.1:3000`. The admin calls the API inside the process, with no HTTP between them, so this is only what its links are built from. Default: `$CMS_API_URL`, or port `$PORT` or 4000 on this computer. |
| `schemaFile` | The `cms.schema.json` of the [content-type builder](builder.md), which admins may then change. Never in production. |
| `version` | What the [environment status](deployment.md#environment-status-in-the-admin-and-over-the-api) shows as the version. |

and gives back:

| | Is |
|---|---|
| `handler` | The API and the admin as `(req, res, next?)`, for `node:http`, Express and others that use Node's request and response. |
| `app` | The API alone, as a [Hono](https://hono.dev) app with its routes under `/api` and `/uploads`. The routes are [Hino](https://github.com/pavlovt/hino) controllers registered on it. |
| `close()` | Stops its timers and closes the database. Call it once, when the app stops, and wait for the promise it returns. |

### Express

Put your own routes first and the handler last:

```js
import express from 'express';

const app = express();
app.get('/hello', (req, res) => res.send('hello'));
app.use(cms.handler);
app.listen(3000);
```

- **Don't put a body parser in front of it.** `app.use(express.json())` before the handler reads the request
  before brace-cms can, and every save answers `400` `invalid`. Give the parser to your own routes
  (`app.post('/orders', express.json(), …)`) or to a router of theirs.
- The same goes for anything that answers or changes requests for every path: a login wall, a CSRF check, a
  rate limit. brace-cms has [its own](security.md); let its paths through.
- With the admin, the handler answers every path your routes left, so nothing after it runs. With
  `admin: false` it answers `/api` and `/uploads` and calls `next()` for the rest, so it can stand anywhere,
  your `404` page after it.

### Hono

The API is a Hono app, so it mounts in yours:

```js
import { Hono } from 'hono';

const app = new Hono();
app.get('/hello', (c) => c.text('hello'));
app.route('/', cms.app);
```

The admin is not a Hono app. It needs Node's request and response, so to have it too, serve with `node:http` and
send your own paths to Hono and the rest to the handler:

```js
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';

const mine = getRequestListener(app.fetch);
const isMine = (url = '/') => url === '/hello' || url.startsWith('/shop/');
createServer((req, res) => (isMine(req.url) ? mine(req, res) : cms.handler(req, res))).listen(3000);
```

### The paths it needs

- **`/api` and `/uploads`** are the API's and the files'.
- **Every other path is the admin's**, unless your app answers it first: the admin has a page for each collection
  at `/<slug>`, pages such as `/login`, `/media` and `/users`, and its own files under `/_app`. A route of your
  app with the same address hides that page of the admin, so keep your routes clear of your collections' slugs.
- **None of them moves under a prefix.** `app.use('/cms', cms.handler)` is not supported: the addresses
  brace-cms writes, such as a file's `url` (`/uploads/…`) and the admin's links, start at the root. If the root
  must be your app's, run brace-cms [beside it](#beside-an-app) on a host name of its own.
- **One admin can run in a process.** It reads its settings from the process's environment: with the admin on,
  `createCms` sets `CMS_API_URL`, and `PROTOCOL_HEADER`, `HOST_HEADER` and `BODY_SIZE_LIMIT` where they are not
  set (with [`trustProxy`](deployment.md#behind-a-proxy) also `ADDRESS_HEADER` and `XFF_DEPTH`). An app that is
  itself built with SvelteKit's Node adapter reads the same variables.

### Reading content in the same process

Your app's server code can ask the API without a network call, through `cms.app.request`. With the
[typed client](types.md#the-client):

```ts
import { createClient } from '@brace-cms/cms/client';
import type { Schema } from './cms-types';

const content = createClient<Schema>({
	url: 'http://cms.internal', // never called: only what the addresses are built from
	fetch: async (url, init) => cms.app.request(url, init),
});
const { docs } = await content.posts.list({ limit: 10 });
```

The same rules apply as over HTTP: public collections without a token, the others with an
[API key](access.md#api-keys) as `token`.

### Stopping

Close the server first, so that no request is cut off halfway, then the CMS:

```js
const server = createServer(cms.handler).listen(3000);

const stop = () =>
	server.close(async () => {
		await cms.close();
		process.exit(0);
	});
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
```

`npx brace-cms` also ends the connections that are still open after ten seconds; `server.closeAllConnections()`
does that.

## Beside an app

Run brace-cms as its own process, on a port only the server itself can reach, and put a proxy in front:

```sh
npx brace-cms --port 4000 --host 127.0.0.1
```

Give it a host name of its own, since the admin needs the root. With Caddy:

```
cms.example.com {
	reverse_proxy 127.0.0.1:4000
}
```

and in the config:

```ts
export default defineConfig({
	url: 'https://cms.example.com', // the address people reach the admin at, for emailed links
	trustProxy: true, // or signing in to the admin fails behind the proxy
	// …
});
```

[Behind a proxy](deployment.md#behind-a-proxy) says what the proxy must send and why, and the rest of the
[deployment guide](deployment.md) covers Docker, backups and `brace-cms doctor`, which checks such a setup
before it goes live.

Your app then reads content from `http://127.0.0.1:4000`, without leaving the server, and gives browsers the
public address for pictures. Those are two settings, not one: see [two addresses](#two-addresses).

If your site's pages should call the API on the site's own host name, with no CORS, the proxy can also send
`/api/*` and `/uploads/*` of that host to brace-cms. The admin stays on its own host name.

## Reading content from a site

[`examples/store`](../../examples/store) is one shop built four times on the same brace-cms backend, with
SvelteKit, Next.js, Nuxt and Angular, each server-rendered, with one test suite that all four pass. The recipes
below are how those sites do it, shortened.

### Two addresses

A server-rendered site reaches the CMS from two places, and they often differ:

- **The site's server** reads content. It can use an address the public can't, such as `http://127.0.0.1:4000`
  or a private network name, and it is where an API key may be kept.
- **The browser** loads pictures and files, whose `url` is `/uploads/…` and needs the public address in front,
  and may send a form or a checkout.

So give the site two settings, as each example does: `CMS_URL` for the server and a public one for the browser.

### The client

Generate the types of your content model and use the [typed client](types.md):

```sh
npx brace-cms types --out src/lib/cms-types.ts
```

```ts
import { createClient } from '@brace-cms/cms/client';
import type { Schema } from './cms-types';

const cms = createClient<Schema>({ url: process.env.CMS_URL ?? 'http://localhost:4000' });

const found = await cms.posts.list({ where: { slug: { eq: slug } }, limit: 1, depth: 1 });
const post = found.docs[0]; // undefined when there is none: answer 404
```

A site that isn't TypeScript, or isn't JavaScript, calls the [API](api.md) with whatever it has:
`GET /api/posts?where[slug][eq]=hello&depth=1`.

- **Public collections** (`access: { read: 'public' }`) need no token. For the others, create a read-only
  [API key](access.md#api-keys) limited to the collections the site shows, and keep it on the site's server:
  `createClient({ url, token: process.env.CMS_TOKEN })`. A key in a web page can be read by anyone.
- **`depth: 1`** fills in relations and uploads, so `post.author` is the author and `post.cover` the file with
  its `url`.
- **Rich text** is a tree. [`renderRichText`](getting-started.md#read-it-from-a-site) turns it into escaped HTML
  for the framework's own way of inserting HTML, and its `uploads` option puts the public address in front of
  pictures and links to files: `renderRichText(post.body, { uploads: publicCmsUrl })`.
- **Pictures** are `publicCmsUrl + post.cover.url`, with `?w=800&format=webp` for a
  [resized copy](media.md#resized-images).

### SvelteKit

Read in a server `load`, with the `fetch` SvelteKit gives it:

```ts
// src/routes/blog/[slug]/+page.server.ts
import { CMS_URL } from '$app/env/private'; // SvelteKit 3; in SvelteKit 2, '$env/static/private'
import { error } from '@sveltejs/kit';
import { createClient } from '@brace-cms/cms/client';
import type { Schema } from '$lib/cms-types';

export const load = async ({ params, fetch }) => {
	const cms = createClient<Schema>({ url: CMS_URL, fetch });
	const { docs } = await cms.posts.list({ where: { slug: { eq: params.slug } }, limit: 1, depth: 1 });
	if (!docs[0]) error(404);
	return { post: docs[0] };
};
```

The page shows `data.post`, with `{@html renderRichText(post.body)}` for the text. See
[`examples/store/sveltekit`](../../examples/store/sveltekit).

### Next.js

A page of the App Router is a server component, so it reads directly:

```tsx
// app/blog/[slug]/page.tsx
import { notFound } from 'next/navigation';
import { renderRichText } from '@brace-cms/cms';
import { cms } from '@/lib/cms'; // createClient<Schema>({ url: process.env.CMS_URL })

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
	const { slug } = await params;
	const { docs } = await cms.posts.list({ where: { slug: { eq: slug } }, limit: 1, depth: 1 });
	const post = docs[0];
	if (!post) notFound();
	return (
		<article>
			<h1>{post.title}</h1>
			<div dangerouslySetInnerHTML={{ __html: renderRichText(post.body) }} />
		</article>
	);
}
```

The browser's address is a `NEXT_PUBLIC_…` variable, which Next.js puts into the build. See
[`examples/store/next`](../../examples/store/next).

### Nuxt

Keep both addresses in `runtimeConfig`, pick one by where the code runs, and read with `useAsyncData`, which
runs on the server and hands the result to the browser:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
	// NUXT_CMS_URL and NUXT_PUBLIC_CMS_URL change them
	runtimeConfig: { cmsUrl: 'http://localhost:4000', public: { cmsUrl: 'http://localhost:4000' } },
});

// app/composables/useCms.ts
import { createClient } from '@brace-cms/cms/client';
import type { Schema } from '~/cms-types';

export const useCms = () => {
	const config = useRuntimeConfig();
	return createClient<Schema>({ url: import.meta.server ? config.cmsUrl : config.public.cmsUrl });
};
```

```vue
<script setup lang="ts">
const slug = String(useRoute().params.slug);
const { data: post } = await useAsyncData(`post:${slug}`, async () => {
	const { docs } = await useCms().posts.list({ where: { slug: { eq: slug } }, limit: 1, depth: 1 });
	return docs[0] ?? null;
});
if (!post.value) throw createError({ statusCode: 404, fatal: true });
</script>
```

See [`examples/store/nuxt`](../../examples/store/nuxt).

### Angular

With `@angular/ssr`, read in a route's resolver through a service that picks the address by platform, and
pass the answer to the browser with `TransferState`, so the browser doesn't ask again while it takes the page
over:

```ts
@Injectable({ providedIn: 'root' })
export class Cms {
	private readonly config = inject(CMS_CONFIG); // { cmsUrl, publicCmsUrl }, set on the server from the environment
	private readonly state = inject(TransferState);
	private readonly server = isPlatformServer(inject(PLATFORM_ID));
	readonly client = createClient<Schema>({ url: this.server ? this.config.cmsUrl : this.config.publicCmsUrl });

	async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
		const stateKey = makeStateKey<T>(key);
		if (!this.server && this.state.hasKey(stateKey)) {
			const value = this.state.get(stateKey, undefined as T);
			this.state.remove(stateKey);
			return value;
		}
		const value = await load();
		if (this.server) this.state.set(stateKey, value);
		return value;
	}
}
```

See [`examples/store/angular`](../../examples/store/angular), where the service is `core/store.ts` and the
resolvers are in `core/views.ts`.

### Calling it from the browser

Pages on another host name can't read the API from the browser until the config lists their origins:

```ts
cors: { origins: ['https://www.example.com', 'http://localhost:5173'] },
```

This covers `/api` and `/uploads`. The site's server and its build are not affected. See
[calling the API from other sites](deployment.md#calling-the-api-from-other-sites).

### Preview

Give a collection a `preview` function that returns the page's address on your site, and the editor gets a
**Preview** button that opens it with a token in the address. The site's server reads the draft with it:

```ts
import { previewToken } from '@brace-cms/cms';

const token = previewToken(request.url); // null without a preview token in the address
const post = token
	? await createClient<Schema>({ url: CMS_URL, token }).posts.get(id, { draft: true })
	: await cms.posts.get(id);
```

[Preview](publishing.md#preview) has the rest, live preview included.

### When content changes

A site that renders each request shows a change at once. One that keeps what it rendered, or is built ahead of
time, needs to hear about it: add a [webhook](webhooks.md) in the admin for `entry.publish`, `entry.unpublish`
and `entry.delete`.

- **A static site:** the webhook's URL is your host's build hook. Nothing more is needed.
- **A site with a cache:** point it at a route of the site that checks the signature and clears what it keeps
  for that entry:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

// a route that takes a POST, here as Next.js writes one
export async function POST(request: Request) {
	const raw = await request.text();
	const signature = request.headers.get('x-brace-signature') ?? '';
	const expected = 'sha256=' + createHmac('sha256', process.env.CMS_WEBHOOK_SECRET!).update(raw).digest('hex');
	const ok = signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
	if (!ok) return new Response(null, { status: 401 });

	const { collection, id } = JSON.parse(raw);
	// clear what the site keeps for this collection and entry
	return new Response(null, { status: 204 });
}
```

Webhooks go to public addresses only. When the site is on the same server or network as brace-cms, which is
the case inside and beside an app, allow it with
[`webhooks: { allowPrivate: true }`](webhooks.md#private-addresses), or the call is refused. In the same
process, a [hook](hooks.md) can call your own code instead, with no HTTP.

With a CDN in front of the API, [cache tags and purging](api.md#purging-the-cache) do this for the API's own
answers.

## Sign-in next to the app's own

brace-cms and your app each have their own sign-in, and by default they don't know of each other.

- **The admin** signs people in with its own cookies, all named `brace_…` (`brace_session` is the session),
  `httpOnly` and `SameSite=Lax`. Your app's cookies are not read and not changed. On one host name the two sets
  share the browser's cookie jar, so don't name a cookie of yours `brace_…`.
- **The API** reads a token from the `Authorization` header and never a cookie, so a signed-in session of your
  app can't be used against it from another site, and your app's session means nothing to it.
- **Your site's visitors** are not users of the admin. If the site has accounts of its own, they stay yours.
  If it has none, [visitor accounts](visitors.md) give it sign-up, login and a profile, with access rules that
  can name them; the site keeps the visitor's token in an `httpOnly` cookie
  [set by its own server](visitors.md#keeping-the-token).

To let people who are signed in to your app use the admin without a second login, tell brace-cms who a request
is from with [`auth.resolveUser`](access.md#outside-logins). Inside your app it can read your own session:

```ts
auth: {
	resolveUser: async ({ request }) => {
		const user = await userOfSession(request.headers.get('cookie')); // your app's own lookup
		return user?.staff ? { email: user.email, role: 'editor' } : null;
	},
	passwordLogin: false, // leave out to keep brace-cms's own login too
},
```

It gets the request's headers, not its body, and has five seconds. Someone with the same email as a user in the
admin is that user, with the role set there; anyone else needs a `role`. Return a person only when your app has
checked who they are, and read [outside logins](access.md#outside-logins) first: it says what may be trusted
behind a proxy.

## Links from the admin to your screens

If your app has admin screens of its own, link to them from the admin's navigation, so your people move between
the two as one tool:

```ts
admin: {
	links: [
		{ label: { en: 'Orders', bg: 'Поръчки' }, url: '/ops/orders', roles: ['admin', 'editor'] },
		{ label: 'Help', url: 'https://help.example.com/cms', newTab: true },
	],
},
```

The links are listed in this order under **Links**.

| Option | |
|---|---|
| `label` | A text, or one per language of the admin (`en`, `bg`, `ar`). A language without one gets the English text, or else the first. |
| `url` | A path on the admin's host, such as `/ops/orders`, or an `https:` URL. |
| `roles` | The roles that see the link, your own included; `admin` sees it only if listed. Default: everyone signed in. |
| `newTab` | Open in a new tab. Default: `false`, which leaves the admin. |

The server does not start with any other address: `http:`, `javascript:`, `//host`, a path without the leading
`/`, one with backslashes or spaces (write `%20`), or a URL with a user name in it.

A path is on the admin's host. [Inside a Node app](#inside-a-node-app), answer it before the request reaches
brace-cms, and keep it clear of your collections' slugs and of [the paths the admin uses](#the-paths-it-needs).
[Beside an app](#beside-an-app), where the admin has a host of its own, give your app's full URL, or have the
proxy send that path to your app.

brace-cms never requests the address, and `roles` only hides the link: **your screen must check who is asking**.
On the same host, its server can read the admin's `brace_session` cookie and ask `GET /api/auth/me` with
`Authorization: Bearer <the cookie's value>`, which answers with the user and their role, or `401`.
