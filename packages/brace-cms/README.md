# brace-cms

A small headless CMS in one process. You describe your content in a TypeScript file, and
brace-cms serves a REST API and an admin for it, with the data in a single SQLite file.

**Documentation: https://pavlovt.github.io/brace-cms/**

- **Content model in code:** text, rich text, numbers, dates, slugs, relations, uploads, groups,
  arrays, a block-based page builder, conditional fields and singletons, with unique fields and
  your own validation.
- **Drafts and a publishing workflow:** version history with diffs and restore, autosave,
  scheduled publishing, releases that publish several entries together, preview links and live
  preview.
- **Media library:** uploads with alt text and a focal point, and resized images with
  [sharp](https://sharp.pixelplumbing.com).
- **Access:** two-factor login with an authenticator app, users invited by link, with admin, editor and author roles or roles of your own,
  read-only or read-write API keys, public collections, short-lived preview tokens.
- **Webhooks**, signed and retried, to rebuild a site when content changes.
- **A content-type builder:** on your own computer, `brace-cms dev` lets admins make collections in the admin,
  saved as JSON that your config imports.
- **Forms:** contact and sign-up forms your site sends to, with email notifications, spam protection and CSV export.
- **One SQLite file:** Node's built-in `node:sqlite`, nothing native to install, and backups while
  the server runs.
- **An admin** in English, Bulgarian and Arabic, written in [BraceML](https://github.com/pavlovt/braceml).

Needs Node 24 or later. MIT licensed.

## Start

The quickest way is `npm create @brace-cms@latest my-site`, which asks a few questions and writes a project with
example content. To add brace-cms to a project you already have:

```sh
npm install @brace-cms/cms
```

Create `cms.config.ts`:

```ts
import { defineConfig } from '@brace-cms/cms';

export default defineConfig({
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'slug' },
				{ name: 'body', type: 'richText' },
			],
		},
	],
});
```

```sh
npx brace-cms
```

Open http://localhost:4000 and create the first admin account. Your published posts are at
http://localhost:4000/api/posts.

## Guides

- [Getting started](https://pavlovt.github.io/brace-cms/docs/getting-started/)
- [Adding it to an app or a site](https://pavlovt.github.io/brace-cms/docs/integration/)
- [The content model](https://pavlovt.github.io/brace-cms/docs/content-model/)
- [Publishing](https://pavlovt.github.io/brace-cms/docs/publishing/)
- [Media](https://pavlovt.github.io/brace-cms/docs/media/)
- [Access](https://pavlovt.github.io/brace-cms/docs/access/)
- [Webhooks](https://pavlovt.github.io/brace-cms/docs/webhooks/)
- [API reference](https://pavlovt.github.io/brace-cms/docs/api/)
- [Working with AI assistants](https://pavlovt.github.io/brace-cms/docs/mcp/)
- [Types and a typed client](https://pavlovt.github.io/brace-cms/docs/types/)
- [Deployment](https://pavlovt.github.io/brace-cms/docs/deployment/)

The same guides are in the repository's [`docs/guide`](https://github.com/pavlovt/brace-cms/tree/main/docs/guide)
folder, and the changes in each version in the [changelog](CHANGELOG.md).
## For AI assistants

`node_modules/@brace-cms/cms/dist/llms.txt` is a dense reference for assistants (also at
[pavlovt.github.io/brace-cms/llms.txt](https://pavlovt.github.io/brace-cms/llms.txt)). `npx brace-cms check --json`
validates `cms.config.ts` alone, and `/api/mcp` is an MCP server that signs in with an API key.

## Content as JSON

`brace-cms export`, `import` and `seed` move content in and out. `brace-cms --help` lists the options.

## In your own app

`createCms` from `@brace-cms/cms/server` gives the API and the admin as a Node request handler.
[Adding it to an app or a site](https://pavlovt.github.io/brace-cms/docs/integration/) covers that, running
brace-cms beside an app instead, and reading content from SvelteKit, Next.js, Nuxt and Angular.

