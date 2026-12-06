# The content-type builder

On your own computer you can make collections and fields in the admin instead of writing them. What
you build is saved in `cms.schema.json`, next to `cms.config.ts`, which you commit and deploy like
the rest of your code.

## Set it up

Create `cms.schema.json`, or start with an empty list:

```json
{ "collections": [] }
```

and add its collections to the config:

```ts
import { defineConfig, fromSchema } from '@brace-cms/cms';
import schema from './cms.schema.json' with { type: 'json' };

export default defineConfig({
	collections: [...fromSchema(schema)],
});
```

With `tsc`, turn on `resolveJsonModule` for the import. Then run:

```sh
brace-cms dev
```

Admins now have **Content model** in the menu. Saving writes the file and restarts the server.
`dev` also restarts when you edit `cms.config.ts` or `cms.schema.json` yourself.

## Code stays in TypeScript

The file holds data only: slugs, labels, fields and their options, `access: { read: "public" }`,
`workflow`. Functions go in `cms.config.ts`, as the second argument of `fromSchema`, by collection and
by top-level field:

```ts
fromSchema(schema, {
	posts: {
		hooks: { beforeChange: [stamp] },
		access: { update: ({ user }) => user?.role === 'admin' },
		preview: (doc) => `https://example.com/blog/${doc.slug}`,
		fields: { title: { validate: (title) => (title === 'Test' ? 'Pick a real title' : true) } },
	},
});
```

A field or collection with code can't be renamed or removed in the builder, since the code would
point at nothing. Collections written entirely in TypeScript can sit in the same list; the builder
shows them but doesn't change them.

## What saving does to your content

Before writing, the change is tried on a copy of the database, and nothing is saved if the server
would refuse it, such as making a field unique while two entries share a value. Then you are shown
what will happen:

- **A renamed top-level field** keeps its values: they move to the new name, in entries, the trash
  and version history.
- **A removed field** has its values deleted from entries and the trash. Version history keeps them.
  Renaming a field inside a group, array or block counts as removing it and adding another.
- **A changed type or option** converts nothing. You are told how many entries won't be valid until
  someone edits them.
- **A collection** can only be deleted once it has no entries, the trash included. Its slug can't be
  changed here.

Settings the builder has no controls for, such as `workflow` and field conditions, are kept as they
are; add them to the file by hand. A backup (`brace-cms backup`) before a big change is a good idea.

## Production

`brace-cms start` never lets anyone change the model, and `dev` refuses to run with
`NODE_ENV=production`. `dev` listens on this computer only. Don't set `BRACE_CMS_DEV` yourself: `dev`
uses it to tell the server it starts that the model may be written.

The builder changes only your local database. When you deploy the new `cms.schema.json`:

- A renamed field keeps `renamedFrom` in the file, so the server there won't start until
  `brace-cms rename` has moved its values, as for a field you rename by hand. Deploy before renaming
  the same field again, since only the last old name is kept.
- A removed field's values stay in that database, unused.
