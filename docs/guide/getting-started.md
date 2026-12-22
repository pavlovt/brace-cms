# Getting started

From an empty folder to content you can read from a website, in about five minutes.

brace-cms is a headless CMS in one Node process: you describe your content in a TypeScript file,
and it serves a REST API and an admin for it, with the data in a single SQLite file. It needs
Node 24 or later.

## Start a project

```sh
npm create @brace-cms@latest my-site
```

It asks which template you want (`blank`, `blog` or `site`), whether to add example content, and which extras
(sign-in with passkeys, Docker files, files in a bucket and so on), then writes the project, installs it and
loads the example content. Run `npm run dev` in the new folder and open http://localhost:4000. Every question
has a flag, and `--yes` takes the defaults, for scripts and CI: `npm create @brace-cms@latest my-site -- --template blog --yes`.
`npm create @brace-cms@latest -- --help` lists them.

The rest of this guide builds the same thing by hand, which is also how you add brace-cms to a project you already
have. [Adding it to an app or a site](integration.md) has the rest of that: running it inside your app or beside it,
reading content from your site's framework, and sign-in next to your app's own.

## Install

```sh
npm install @brace-cms/cms
```

## Describe your content

Create `cms.config.ts` next to your `package.json`:

```ts
import { defineConfig } from '@brace-cms/cms';

export default defineConfig({
	collections: [
		{
			slug: 'authors',
			labels: { singular: 'Author', plural: 'Authors' },
			useAsTitle: 'name',
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'bio', type: 'richText' },
			],
		},
		{
			slug: 'posts',
			labels: { singular: 'Post', plural: 'Posts' },
			useAsTitle: 'title',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true, maxLength: 200 },
				{ name: 'slug', type: 'slug' },
				{ name: 'cover', type: 'upload', mimeTypes: ['image/*'] },
				{ name: 'body', type: 'richText' },
				{ name: 'author', type: 'relation', to: 'authors' },
			],
		},
	],
});
```

Each collection becomes a list in the admin and a path in the API: `/api/posts`. The
[content model guide](content-model.md) lists every field type and option.

Node runs the `.ts` file directly, so use only TypeScript that can be stripped: types are fine,
`enum` and `namespace` are not.

## Run it

```sh
npx brace-cms
```

```
brace-cms on http://localhost:4000
  content model: /path/to/cms.config.ts
  database:      /path/to/data/cms.db
```

Open http://localhost:4000. The first time, the admin asks you to create the first admin
account. Do this before the server can be reached by anyone else: until then, whoever opens it
first gets the account.

## Write and publish

In the admin, open **Posts** and add one. Saving keeps it as a **draft**: the API doesn't show it
yet. **Publish** makes the draft the published version. The editor also saves drafts by itself as
you type; see [publishing](publishing.md).

## Read it from a site

`posts` has `access: { read: 'public' }`, so anyone can read its published entries:

```sh
curl http://localhost:4000/api/posts
```

```json
{ "docs": [{ "id": "…", "title": "Hello", "slug": "hello", "body": { "type": "doc", "content": [] }, "…": "…" }], "total": 1, "page": 1, "limit": 20 }
```

Other collections need an API key. Create one under **API keys** in the admin and send it as
`Authorization: Bearer bk_…`; see [access](access.md).

Rich text comes as a document tree. To show it, `brace-cms` has a helper that works on a server
and in the browser:

```ts
import { renderRichText } from '@brace-cms/cms';

const post = await fetch('http://localhost:4000/api/posts?depth=1').then((r) => r.json()).then((r) => r.docs[0]);
const html = renderRichText(post.body); // escaped, safe to insert
```

`depth=1` fills in relations and uploads: `post.author` becomes the author entry, and
`post.cover` the image's details, with its `url`.

## Next

- [Adding it to an app or a site](integration.md): inside a Node app or beside one, and reading from SvelteKit,
  Next.js, Nuxt or Angular.
- [The content model](content-model.md): fields, groups, arrays, blocks, singletons.
- [Publishing](publishing.md): history, scheduling, releases, preview.
- [Media](media.md): uploads and resized images.
- [Deployment](deployment.md): running it on a server, backups.

## Seed content

`npx brace-cms seed` imports `cms.seed.json` into a database that has no entries yet, so it is safe
to run at every start in development:

```json
{
  "entries": [
    { "collection": "authors", "id": "ana", "data": { "name": "Ana" } },
    { "collection": "posts", "data": { "title": "Hello", "author": "ana" }, "published": true }
  ]
}
```

Give an `id` to an entry that another points to. An empty slug is made from its source field.
