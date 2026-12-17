# Hooks and endpoints

Run your own server code when content changes, and add routes of your own to the API.

## Hooks

Hooks belong to a collection in `cms.config.ts`:

```ts
{
	slug: 'posts',
	fields: [/* … */],
	hooks: {
		beforeChange: [
			({ data, operation, cancel }) => {
				if (operation === 'publish' && !data.cover) cancel('Add a cover before publishing');
				return { ...data, readingTime: minutes(data.body) };
			},
		],
		afterChange: [async ({ doc, operation, ctx }) => {
			if (operation === 'publish') await ctx.fetch('https://search.example.com/index', { method: 'POST', body: JSON.stringify(doc) });
		}],
		afterDelete: [async ({ id, signal }) => { /* … */ }],
	},
}
```

| Hook | Runs | Can |
|---|---|---|
| `beforeChange` | before the entry is written | change the data, or stop the change |
| `afterChange` | after it is written | do more; an error undoes the change |
| `afterDelete` | after an entry is deleted | do more; an error brings the entry back |

`operation` is `create`, `update`, `restore`, `publish`, `unpublish` or `stage`. Saving with
`?publish=1` is one `create` or `update` with `publish: true`, so code that cares about publishing
checks `publish || operation === 'publish'`. Autosaves run hooks too, with `autosave: true`. Hooks
also run for scheduled publishing and releases, where `user` and `key` are `null` unless someone
clicked **Publish now**.

Every hook gets `collection`, `id`, `user`, `key`, `site`, `ctx` and `signal`.

- `beforeChange` also gets `data` (the draft as it is about to be saved), `doc` (the draft as it is,
  `null` for a new entry), `publish`, `autosave`, `stage` and `cancel(reason)`. Change `data` or
  return another object; it is checked like a request, `validate` functions included. For `publish`,
  `unpublish` and `stage`, `data` is the current draft, and a change to it is saved first.
- `afterChange` also gets `doc` (as saved), `previousDoc`, `publish` and `autosave`.
- `afterDelete` also gets `doc`, as it was.

Deleting has no `before` hook. Localized fields are maps of locales, such as
`{ "en": "…", "bg": "…" }`.

Forms have hooks of their own, `beforeSubmit` and `afterSubmit`; see [forms](forms.md#hooks).

For simple reactions such as an email or a call to another service, [automations](automations.md) need no code.

## Order, time limits and errors

A hook is a function, or an object with these:

```ts
{ name: 'index', priority: 50, timeout: 10_000, onError: 'continue', handler: async (args) => { /* … */ } }
```

| Option | Default | Does |
|---|---|---|
| `priority` | `100` | Lower runs first; hooks with the same priority run in the order listed. |
| `timeout` | `5000` | Milliseconds. `signal` is aborted when they are up, and the hook has failed. |
| `onError` | `'abort'` | `abort` undoes the change; `continue` logs the error and goes on. |
| `name` | `posts.afterChange[0]` | Shown in errors, the history and the audit log. A collection can't have two of a name. |

What the caller gets:

- `cancel(reason)`: `422` `{ "error": "cancelled", "reason": "…", "hook": "…" }`, even with `onError: 'continue'`.
- A hook that fails with `abort`: `500` `{ "error": "hook_failed", "hook": "…", "saved": false }`. The
  error itself goes to the server's log, not to the caller.
- Data from a hook that doesn't pass the checks: the usual `400` `invalid`, with the `hook`.
- The entry changed while the hooks or the request's own checks ran: `409` `conflict` (`412` `stale` with
  `If-Match`), and nothing is written. Try again.

A release is all or nothing: one hook that stops one entry stops every entry in it, and the release
stays open. A scheduled publish that a hook stops is skipped, and the audit log records it as
`entry.publish_skipped`; a scheduled release stays open, without a time, as `release.publish_failed`.

### Undoing an after hook

`after` hooks run once the change is written, so for as long as they take, others can see it. When
one fails with `abort`, the entry is put back as it was, with no version in the history and no
[webhook](webhooks.md). If the entry has changed again in the meantime, the change is kept and the
answer has `"saved": true`. What the hooks did elsewhere, such as an email or another entry, is not
undone. To check something before anyone can see it, use `beforeChange`.

A hook that runs past its time limit isn't killed: JavaScript can't stop a function from outside.
Pass `signal` to what you call, and note that a hook which never `await`s blocks the whole server.

## ctx

`ctx` is how hooks and endpoints reach the CMS:

```ts
const { docs } = await ctx.content.list('posts', { where: { category: { eq: 'news' } }, limit: 10 });
const author = await ctx.content.get('authors', docs[0].author as string);
await ctx.content.update('posts', docs[0].id, { featured: true }, { publish: true });
```

- `ctx.content`: `get`, `list`, `create`, `update`, `publish`, `unpublish` and `delete`. Reads see the
  published copy unless `draft: true`. `delete` of an entry that others point to takes `force: true`.
- `ctx.media`: `get` and `list`.
- `ctx.fetch`: `fetch`, stopped when the hook is.

These calls go through the API, so they are validated, versioned, sent to webhooks and logged like
any other, with the hook's name as the author. Roles and access rules don't apply to them: a hook can
read and write everything. A workflow still does, so publishing needs the publish stage.

They also run hooks. A hook that changes the entry it runs for would go on for ever; after 5 levels
it fails. To change the entry being saved, return data from `beforeChange` instead. `ctx` works only
while its hook runs.

## Modules and permissions

A module is a group of hooks and endpoints that says what it needs:

```ts
export default defineConfig({
	collections: [/* … */],
	modules: [
		{
			name: 'search',
			label: 'Search index',
			permissions: ['content:read', 'network'],
			allowedHosts: ['search.example.com'],
			collections: ['posts'],
			hooks: { afterChange: [/* … */] },
			endpoints: [/* … */],
		},
	],
});
```

Its `ctx` does only what it lists; with no `permissions`, nothing.

| Permission | Allows |
|---|---|
| `content:read` | `ctx.content.get` and `list` |
| `content:write` | `create`, `update` and `delete` |
| `content:publish` | `publish` and `unpublish`, and with `content:write`, `{ publish: true }` |
| `media:read` | `ctx.media` |
| `network` | `ctx.fetch`, to the `allowedHosts` only |

A host is exact, or `*.example.com` for its subdomains (not `example.com` itself). A module's
`ctx.fetch` doesn't follow redirects, so a listed host can't send the call elsewhere.

`collections` limits the hooks to those collections; without it they run for all. The hooks are
otherwise the same as a collection's own, and run in one order with them, by `priority`. Admins see
every module and its permissions under **Modules**.

This is not a sandbox. A module is code in the same process: it can import what it likes, call the
global `fetch`, and change the `data` of its `beforeChange` hooks without `content:write`. The
permissions catch mistakes and show what a module means to do; read code you didn't write before you
add it. Hooks and endpoints outside a module may do everything.

## Custom endpoints

```ts
export default defineConfig({
	collections: [/* … */],
	endpoints: [
		{
			method: 'POST',
			path: '/posts-count/:category',
			access: 'public',
			handler: async ({ params, ctx }) => {
				const { total } = await ctx.content.list('posts', { where: { category: { eq: params.category } }, limit: 1 });
				return { total };
			},
		},
	],
});
```

The route is under `/api`, here `/api/posts-count/:category`. Its first part can't be a collection or
a name the API uses.

`access` is `'public'`, or a function of `{ user, key, site }` that returns whether to let the caller
in. Without it, any logged-in user or API key may call the endpoint, whatever their role, so check
`user.role` yourself where it matters: `ctx` can do everything.

The handler gets `request` (a standard `Request`), `params`, `user`, `key`, `site` and `ctx`. Return a
`Response`, a value to send as JSON, or nothing for a `204`. Read bodies with `request.json()` and
check them: nothing has been validated. Limit public endpoints that do costly work at your proxy.
