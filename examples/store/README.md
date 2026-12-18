# Store example: one CMS, four front-ends

A coffee roaster's site in English and Spanish, built four times on the same brace-cms backend: with
**SvelteKit**, **Next.js**, **Nuxt** (Vue) and **Angular**. Each site is a server-rendered app that reads the CMS's
public API and has the same pages:

- a home page, a **shop** (categories, sorting, pages, sizes, stock, a cart that lives in the browser) and **Stripe
  Checkout**;
- a **blog** whose posts mention products, and the products' pages list the posts that mention them;
- **search**, a **contact** form, and the pages an editor writes in the CMS: *About us*, *Shipping & returns*,
  *FAQ*, *Terms & conditions*, *Privacy policy* and *Cookies*;
- every page in two languages, each with its own address (`/es/shop/etiopia-yirgacheffe`), `hreflang` links, a
  canonical link, a language switcher that goes to the same page, a `sitemap.xml` and a `robots.txt`.

| Folder | What it is | Port |
| --- | --- | --- |
| [`cms/`](cms) | The backend: the config, a seed (13 products, 6 posts, 6 pages, 6 FAQs, 19 pictures) and a contact form | 4000 |
| [`shared/`](shared) | `@store/shared`: what the four sites have in common, so they differ only in the framework: the API client, the cart, rich text, the messages in both languages and one stylesheet | |
| [`sveltekit/`](sveltekit) | SvelteKit 3, Svelte 5 with runes, `adapter-node`, BraceML templates | 5301 |
| [`next/`](next) | Next.js 16, App Router, server components, re-runes | 5302 |
| [`nuxt/`](nuxt) | Nuxt 4, Vue 3, re-runes and BraceML templates | 5303 |
| [`angular/`](angular) | Angular 22 with `@angular/ssr`, standalone components, no zone.js, re-runes and BraceML templates | 5304 |
| [`e2e/`](e2e) | One Playwright suite (35 tests) that every site must pass | |

The folder is its own pnpm workspace, apart from the one of the repository, and the CMS is the one in
[`packages/brace-cms`](../../packages/brace-cms), linked, so the examples show what the repository does today.

## Run it

You need Node 24 and pnpm, and the checkouts of [re-runes](https://github.com/pavlovt/re-runes) and BraceML next to
this repository (see [re-runes and BraceML](#re-runes-and-braceml)). From the repository root, build the CMS once:

```powershell
pnpm install
pnpm build
```

Then in this folder:

```powershell
cd examples/store
pnpm install
pnpm --dir shared build
pnpm seed      # a new database in cms/data, with the content and the pictures
pnpm cms       # http://localhost:4000, with the admin at /admin
```

In another terminal, run a site: its `dev` script for working on it, or `build` and `start`.

```powershell
cd examples/store/sveltekit   # or next, nuxt, angular
pnpm dev
```

Open <http://localhost:5301/> (Next 5302, Nuxt 5303, Angular 5304). The root sends you to the language of your browser.
The CMS's admin is at <http://localhost:4000/admin>: change a title, publish a post, and reload the site.

### Settings

| Variable | Read by | Default |
| --- | --- | --- |
| `CMS_URL` | The sites' servers (`NUXT_CMS_URL` for Nuxt): where they reach the CMS | `http://localhost:4000` |
| `PUBLIC_CMS_URL` | The sites, for what the browser asks: pictures, the contact form and checkout (`NEXT_PUBLIC_CMS_URL` for Next, `NUXT_PUBLIC_CMS_URL` for Nuxt) | `http://localhost:4000` |
| `SITE_URL` | The sites (`NUXT_PUBLIC_SITE_URL` for Nuxt): their own address, for canonical links and the sitemap. The CMS reads it for Stripe's return pages | the site's port |
| `STRIPE_SECRET_KEY` | The CMS: turns the `shop` on. Without a key the shop is off: the cart works, and checkout says it is unavailable | not set |
| `CONTACT_LIMIT` | The CMS: messages one address may send in ten minutes | 5 |

For a real payment, put a Stripe test key in `STRIPE_SECRET_KEY`, add the webhook as the
[shop guide](../../docs/guide/shop.md) says, and start the CMS again. The CMS accepts requests from the four sites'
ports (`cors.origins` in [`cms/cms.config.ts`](cms/cms.config.ts)); add your own address there when you move the
sites.

## The tests

The sites answer to one contract (the same routes, the same texts, a few `data-testid` attributes and an
`html[data-ready]` attribute that says the page can be used), so one suite tests them all. It needs the CMS and one site
running:

```powershell
cd examples/store/e2e
$env:BASE_URL = 'http://localhost:5301'   # the site to test
pnpm test
```

The suite mocks Stripe, so it needs no key. `pnpm e2e <site>` in this folder does all of it: it seeds a new database,
starts the CMS (on `CMS_PORT`, 4000 unless you set it), builds and starts the site, runs the suite and stops what it
started.

```powershell
pnpm e2e angular
```

## What each site shows

The four sites are written in the way each framework asks for, not as copies of each other.

- **SvelteKit**: `load` functions on the server, a `[locale=locale]` route with a parameter matcher, `+server.ts`
  endpoints for the sitemap and robots, a `handle` hook that sets `<html lang>`, and the cart as a rune-based store.
- **Next.js**: server components read the CMS; `proxy.ts` sends `/` to a language; client components are only the
  cart, the add-to-cart form, the contact form and the checkout button.
- **Nuxt**: `useAsyncData` for each page, a route middleware that refuses an unknown language, Nitro routes for the
  sitemap and robots, and composables for the CMS, the cart and the head.
- **Angular**: a router resolver per page reads the CMS and sets the `<head>` and the 404 status, the answer travels to
  the browser in `TransferState` so the browser doesn't ask twice, and an Express server handles `/`, the sitemap and
  robots.

## re-runes and BraceML

The React, Vue and Angular sites write their state with [re-runes](https://github.com/pavlovt/re-runes) (`$state`,
`$derived`, `$effect`, `persisted`, `resource`), and every site but Next writes its templates in BraceML.

- **The cart** is a `persisted` value in a `cart.rune.ts` file: the first paint is the empty cart, and what the browser
  stored follows after hydration.
- **The shop and blog lists** are a `resource` of the query. The server loads it and hands it to the browser
  (`dehydrate()` and `hydrate`), so the first page makes no request; filtering or paging in the browser asks the CMS
  once, and going back to a page already seen doesn't ask again.
- **Templates**: SvelteKit and Nuxt use `<template lang="braceml">` in their components. Angular has
  `*.component.braceml` files that `braceml build src -t angular` turns into the `.component.html` files (git ignores
  them; the `dev`, `build` and `check` scripts run it first). Next stays JSX: BraceML has no Next.js integration yet.
- **Linked, not installed**: `resource` is not in the published `@re-runes/*` packages yet, so `package.json` links the
  checkout in `../small/re-runes` (`link:../../../../small/re-runes/packages/…`), and SvelteKit's `braceml check` uses
  the checkout in `../braceml` (the published CLI can't type-check `$app/env/*` on SvelteKit 3 yet). Build those
  checkouts first (`pnpm build` in each). Angular installs re-runes as an *injected* copy (`file:`, with
  `dependenciesMeta` and the `overrides` in this folder's `package.json`), so the app and the package share one
  `@angular/core`; run `pnpm install` again after you rebuild re-runes. Nuxt needs `resolve.dedupe: ['vue']` for the same
  reason, and Next `turbopack.root` to read the linked folder. Once the packages are published, replace the links with
  versions.
- A language-switcher link on Next's server-rendered shell isn't updated when the shop's filter changes in the browser
  (the filter is client state): it points to the page as the server rendered it.

## Things to know

- Content has its own address in each language (the slug is a localized field). The structure of the site (`/shop`,
  `/cart`, `/blog`) is in English in both.
- The cart is in the browser (`localStorage`). The CMS reads every price again at checkout, so a changed cart can't
  change what is paid.
- Orders don't record the language they were made in. Visitor accounts, translated emails and draft preview are not
  part of this example.
