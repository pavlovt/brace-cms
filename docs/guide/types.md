# Types and a typed client

Turn your content model into TypeScript types, and read the API from your site with fields, filters
and results checked.

## Generating

```sh
npx brace-cms types
```

This reads `cms.config.ts` and writes `cms-types.ts` in the current folder; `--out src/lib/cms-types.ts`
puts it elsewhere, and `--config` names another config. It doesn't open the database. Run it again
after changing the config, and commit the file or make it part of your build.

It holds an interface per collection, named after the slug (`blog-posts` → `BlogPosts`), `Locale`,
`Site`, and a `Schema` for the client. It imports its helper types from `@brace-cms/cms/client`, so the
project that uses it needs `@brace-cms/cms` installed.

## Field types

| Field | Type |
|---|---|
| `text`, `textarea`, `slug`, `email`, `url`, `color`, `date`, `datetime` | `string` |
| `number`, `boolean` | `number`, `boolean` |
| `money` | `{ amount: number; currency: string }`, or `currency: "EUR"` when the field has one currency; filter and sort on `"price.amount"` and `"price.currency"` |
| `json` | `unknown` |
| `richText` | `RichTextNode` |
| `select` | the option values, such as `'news' \| 'guide'` |
| `relation`, `upload` | an id, or with `depth` the entry or file; a list with `many` |
| `group`, `array`, `blocks` | an object, a list of rows, a list of blocks told apart by `blockType` |

A field is certain to be there, such as `title: string`, when it is `required` and has no
`condition`, or is a group, array or blocks field that isn't localized. Others are optional and may be
`null`. A field with a read rule is always optional, as the caller may not see it. An entry saved
before a field became required still lacks it until it is saved again.

## The client

```ts
import { createClient } from '@brace-cms/cms/client';
import type { Schema } from './cms-types';

const cms = createClient<Schema>({ url: 'https://cms.example.com' });

const { docs, total } = await cms.posts.list({
	where: { category: { eq: 'news' }, publishedAt: { gte: new Date('2026-01-01') } },
	sort: '-publishedAt',
	limit: 10,
	depth: 1,
});
const post = await cms.posts.get(id); // null when there is none
const settings = await cms.settings.get(); // a singleton
```

It uses `fetch`, so it runs on servers and in browsers. A collection whose slug has a `-` is
`cms['blog-posts']`. A page on another domain needs its origin in
[`cors.origins`](deployment.md#calling-the-api-from-other-sites).

`createClient` takes:

| Option | Is |
|---|---|
| `url` | Where the CMS is. |
| `token` | An API key or a preview token. Without one, only public collections can be read. Keep a key out of browser code. |
| `site`, `locale` | What to read unless a call says otherwise. |
| `fetch` | Used instead of the global one. |

```ts
// SvelteKit: pass the load function's fetch
export const load = async ({ fetch }) => {
	const cms = createClient<Schema>({ url: CMS_URL, fetch });
	return { posts: await cms.posts.list() };
};
```

`list` takes `where`, `sort`, `limit`, `page`, `q` and [`search`](api.md#search), and both `list` and `get` take `depth`,
`select`, `draft`, `locale` and `site`:

- **`where`** has the [conditions of the API](api.md#filtering), by field type: `contains` on text,
  `lt` and `gt` on numbers and dates, only `exists` on rich text and groups. A `Date` may stand for a
  `datetime`. Fields with a read rule can't be filtered by. Values of `in` and `nin` can't hold commas.
- **`select: ['title', 'slug']`** returns those and the `id`, and the result's type says so.
- **`depth`** (0 to 3) fills in relations and uploads. A filled-in relation is the entry, the id when
  you can't read that collection, or `null` when it is gone: check with `typeof post.author === 'object'`.
- **`draft: true`** reads drafts, which takes a token that may, and adds `status`, `createdBy` and,
  with a workflow, `stage`. See [`previewToken`](publishing.md#preview) for preview links. Related
  entries of a draft have these too, though their types don't list them.
- **`locale`** is one language, with missing values taken from the default one.

A missing entry is `null`. Everything else the API refuses throws a `CmsError` with `status`,
`error` (such as `unauthorized` or `invalid`) and `issues`.

`cms.readFlags({ site, locale, signal, headers })` returns the [feature flags](flags.md#reading-flags-in-your-front-end), typed by the `flags` of `Schema`, which `brace-cms types` writes when the config has `flags`. Collections that brace-cms keeps for itself, such as `feature-flags`, are left out of the types. A collection can't be called `readFlags`.

The client only reads. To write, call the [API](api.md) with `fetch`. It has no `locale: 'all'` or
`fallback`; call the API for those too.
